use super::kill;
use std::{
    io::{self, Read},
    process,
    process::ExitStatus,
    time::{Duration, Instant},
};

// The health observer and graceful-stop loop also poll Child. Keep the
// reaping handle private so all three paths clean up before releasing PID.
pub(crate) struct Child {
    root: process::Child,
    reaped: Option<ExitStatus>,
    pub(super) descendants_forced: bool,
    drained: bool,
    #[cfg(test)]
    pub(crate) stdin: Option<process::ChildStdin>,
}

impl Child {
    pub(super) fn new(root: process::Child) -> Self {
        #[cfg(test)]
        let mut root = root;
        Self {
            #[cfg(test)]
            stdin: root.stdin.take(),
            root,
            reaped: None,
            descendants_forced: false,
            drained: false,
        }
    }

    pub(crate) fn id(&self) -> u32 {
        self.root.id()
    }

    pub(super) fn kill(&mut self) -> io::Result<()> {
        self.root.kill()
    }

    pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.try_wait_until(Instant::now() + super::SETTLEMENT_TIMEOUT)
    }

    pub(super) fn try_wait_until(&mut self, deadline: Instant) -> io::Result<Option<ExitStatus>> {
        if self.reaped.is_some() || !exited(self.id())? {
            return Ok(self.reaped);
        }
        // The waitable leader pins its group number even after a natural
        // exit. Signal once, while no subsequent launch can own that ID.
        if !self.descendants_forced && has_live_members(self.id(), deadline)? {
            self.descendants_forced = signal_group(self.id(), 9)?;
        }
        let status = self.root.wait()?;
        self.reaped = Some(status);
        Ok(self.reaped)
    }

    pub(super) fn group_drained(&mut self) -> io::Result<bool> {
        // After reap only probe for disappearance. A reused number must
        // never receive a termination signal, including on a retry.
        if !self.drained {
            self.drained = !signal_group(self.id(), 0)?;
        }
        Ok(self.drained)
    }

    #[cfg(test)]
    pub(crate) fn wait(&mut self) -> io::Result<ExitStatus> {
        self.stdin.take();
        loop {
            if let Some(status) = self.try_wait()? {
                return Ok(status);
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
}

fn exited(pid: u32) -> io::Result<bool> {
    const P_PID: i32 = 1;
    const WNOHANG: i32 = 1;
    const WEXITED: i32 = 4;
    #[cfg(target_os = "macos")]
    const WNOWAIT: i32 = 0x20;
    #[cfg(not(target_os = "macos"))]
    const WNOWAIT: i32 = 0x0100_0000;
    extern "C" {
        fn waitid(kind: i32, id: u32, info: *mut std::ffi::c_void, options: i32) -> i32;
    }
    // Linux and Darwin siginfo_t start with int si_signo and fit in
    // 128 bytes. Only inspect that field. std performs the final wait.
    #[repr(C, align(16))]
    struct SigInfo([i32; 32]);
    let mut info = SigInfo([0; 32]);
    let options = WEXITED | WNOHANG | WNOWAIT;
    if unsafe { waitid(P_PID, pid, info.0.as_mut_ptr().cast(), options) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.0[0] != 0)
}

// A signal to the zombie leader alone can succeed. Classify forced
// descendant cleanup from live membership, not from kill's return alone.
fn has_live_members(leader: u32, deadline: Instant) -> io::Result<bool> {
    if Instant::now() >= deadline {
        return Err(io::ErrorKind::TimedOut.into());
    }
    let mut ps = process::Command::new("/bin/ps")
        .args(["-axo", "pid=,pgid=,stat="])
        .env("LC_ALL", "C")
        .stdout(process::Stdio::piped())
        .spawn()?;
    // Drain concurrently: even a healthy ps can fill a pipe before exit.
    let mut stdout = ps.stdout.take().expect("piped ps output");
    let (send, receive) = std::sync::mpsc::channel();
    let cancel = |ps: &mut process::Child| {
        let _ = ps.kill();
        let _ = ps.wait();
    };
    std::thread::Builder::new()
        .spawn(move || {
            let mut bytes = Vec::new();
            let _ = send.send(stdout.read_to_end(&mut bytes).map(|_| bytes));
        })
        .inspect_err(|_| cancel(&mut ps))?;
    let status = loop {
        if let Some(status) = ps.try_wait().inspect_err(|_| cancel(&mut ps))? {
            break status;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            cancel(&mut ps);
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Process group inspection timed out",
            ));
        }
        std::thread::sleep(remaining.min(Duration::from_millis(5)));
    };
    let output = receive
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| {
            io::Error::new(io::ErrorKind::TimedOut, "Process group output unavailable")
        })??;
    if !status.success() || output.is_empty() {
        return Err(io::Error::other("Cannot inspect sidecar process group"));
    }
    let id = leader.to_string();
    for row in String::from_utf8_lossy(&output).lines() {
        let mut fields = row.split_whitespace();
        let (Some(pid), Some(group), Some(state)) = (fields.next(), fields.next(), fields.next())
        else {
            return Err(io::Error::other(
                "Invalid sidecar process group observation",
            ));
        };
        if group == id && pid != id && !state.starts_with('Z') {
            return Ok(true);
        }
    }
    Ok(false)
}

fn signal_group(leader: u32, signal: i32) -> io::Result<bool> {
    if unsafe { kill(-(leader as i32), signal) } == 0 {
        return Ok(true);
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(3) {
        return Ok(false);
    }
    Err(error)
}
