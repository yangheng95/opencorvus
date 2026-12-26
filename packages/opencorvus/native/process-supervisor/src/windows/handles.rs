use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows_sys::Win32::System::Threading::{
    DeleteProcThreadAttributeList, InitializeProcThreadAttributeList, UpdateProcThreadAttribute,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
};

pub(super) struct Handle(pub(super) HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

pub(super) struct ProcessThreadAttributeList {
    pub(super) _storage: Vec<usize>,
    streams: Box<[HANDLE]>,
    _jobs: Box<[HANDLE]>,
    pub(super) pointer: *mut c_void,
}

impl ProcessThreadAttributeList {
    pub(super) fn for_job(job: HANDLE, handles: Option<&StandardHandles>) -> Result<Self, String> {
        let mut streams = Vec::new();
        if let Some(handles) = handles {
            for handle in [handles.input, handles.output, handles.error] {
                if !handle.is_null() && handle != INVALID_HANDLE_VALUE && !streams.contains(&handle)
                {
                    streams.push(handle);
                }
            }
            if streams.is_empty() {
                return Err("No valid standard handles to inherit".into());
            }
        }
        let slots = if streams.is_empty() { 1 } else { 2 };
        let mut byte_count = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), slots, 0, &mut byte_count);
        }
        if byte_count == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "InitializeProcThreadAttributeList size query failed (win32={error})"
            ));
        }

        let word_count = byte_count.div_ceil(std::mem::size_of::<usize>());
        let mut storage = vec![0usize; word_count];
        let pointer = storage.as_mut_ptr() as *mut c_void;
        let initialized =
            unsafe { InitializeProcThreadAttributeList(pointer, slots, 0, &mut byte_count) };
        if initialized == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "InitializeProcThreadAttributeList failed (win32={error})"
            ));
        }

        let list = Self {
            _storage: storage,
            _jobs: Box::new([job]),
            streams: streams.into_boxed_slice(),
            pointer,
        };
        list.install(
            PROC_THREAD_ATTRIBUTE_JOB_LIST as usize,
            &list._jobs,
            "JOB_LIST",
        )?;
        if !list.streams.is_empty() {
            list.install(
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                &list.streams,
                "HANDLE_LIST",
            )?;
        }
        Ok(list)
    }

    fn install(&self, key: usize, values: &[HANDLE], name: &str) -> Result<(), String> {
        let updated = unsafe {
            UpdateProcThreadAttribute(
                self.pointer,
                0,
                key,
                values.as_ptr().cast(),
                std::mem::size_of_val(values),
                null_mut(),
                null(),
            )
        };
        if updated == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "UpdateProcThreadAttribute(PROC_THREAD_ATTRIBUTE_{name}) failed (win32={error})"
            ));
        }
        Ok(())
    }
}

impl Drop for ProcessThreadAttributeList {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.pointer);
        }
    }
}

pub(super) struct SuspendedTarget {
    pub(super) job: Handle,
    pub(super) process: Handle,
    pub(super) thread: Handle,
    pub(super) pid: u32,
}

pub(super) struct StandardHandles {
    pub(super) input: HANDLE,
    pub(super) output: HANDLE,
    pub(super) error: HANDLE,
}

pub(super) fn inherited_standard_handles() -> Result<StandardHandles, String> {
    let handles = StandardHandles {
        input: unsafe { GetStdHandle(STD_INPUT_HANDLE) },
        output: unsafe { GetStdHandle(STD_OUTPUT_HANDLE) },
        error: unsafe { GetStdHandle(STD_ERROR_HANDLE) },
    };
    for (label, handle) in [
        ("stdin", handles.input),
        ("stdout", handles.output),
        ("stderr", handles.error),
    ] {
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "Windows supervisor {label} handle is unavailable (win32={error})"
            ));
        }
    }
    Ok(handles)
}

pub(super) fn wide_null(value: &str) -> Result<Vec<u16>, super::arguments::LaunchError> {
    super::arguments::validate_string("Windows string", value)?;
    Ok(std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect())
}
