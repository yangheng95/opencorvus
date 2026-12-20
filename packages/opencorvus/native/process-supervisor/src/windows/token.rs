use super::handles::Handle;
use super::protocol::SandboxProfile;
use std::ffi::c_void;
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{GetLastError, HANDLE};
use windows_sys::Win32::Security::{
    AllocateAndInitializeSid, CreateRestrictedToken, FreeSid, GetLengthSid, SetTokenInformation,
    TokenIntegrityLevel, DISABLE_MAX_PRIVILEGE, PSID, SID_AND_ATTRIBUTES, SID_IDENTIFIER_AUTHORITY,
    TOKEN_ADJUST_DEFAULT, TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL,
    TOKEN_QUERY,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
const SECURITY_MANDATORY_LOW_RID: u32 = 0x0000_1000;

pub(super) fn create_sandbox_token(profile: SandboxProfile) -> Result<Handle, String> {
    let mut base_token: HANDLE = null_mut();
    let opened = unsafe {
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ASSIGN_PRIMARY | TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ADJUST_DEFAULT,
            &mut base_token,
        )
    };
    if opened == 0 || base_token.is_null() {
        let error = unsafe { GetLastError() };
        return Err(format!("OpenProcessToken failed (win32={error})"));
    }
    let base_token = Handle(base_token);

    let mut restricted_token: HANDLE = null_mut();
    let created = unsafe {
        CreateRestrictedToken(
            base_token.0,
            DISABLE_MAX_PRIVILEGE,
            0,
            null(),
            0,
            null(),
            0,
            null(),
            &mut restricted_token,
        )
    };
    if created == 0 || restricted_token.is_null() {
        let error = unsafe { GetLastError() };
        return Err(format!(
            "CreateRestrictedToken(DISABLE_MAX_PRIVILEGE) failed (win32={error})"
        ));
    }
    let restricted_token = Handle(restricted_token);

    if profile == SandboxProfile::LowIntegrityReadOnly {
        let authority = SID_IDENTIFIER_AUTHORITY {
            Value: [0, 0, 0, 0, 0, 16],
        };
        let mut low_sid: PSID = null_mut();
        let allocated = unsafe {
            AllocateAndInitializeSid(
                &authority,
                1,
                SECURITY_MANDATORY_LOW_RID,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                &mut low_sid,
            )
        };
        if allocated == 0 || low_sid.is_null() {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "AllocateAndInitializeSid(SECURITY_MANDATORY_LOW_RID) failed (win32={error})"
            ));
        }
        struct AllocatedSid(PSID);
        impl Drop for AllocatedSid {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe {
                        FreeSid(self.0);
                    }
                }
            }
        }
        let low_sid = AllocatedSid(low_sid);
        let sid_len = unsafe { GetLengthSid(low_sid.0) } as usize;
        let header_len = std::mem::size_of::<TOKEN_MANDATORY_LABEL>();
        let total_bytes = header_len + sid_len;
        let word_count = total_bytes.div_ceil(std::mem::size_of::<usize>());
        let mut buffer = vec![0usize; word_count];
        let buffer_ptr = buffer.as_mut_ptr() as *mut u8;
        unsafe {
            let inline_sid = buffer_ptr.add(header_len);
            std::ptr::copy_nonoverlapping(low_sid.0 as *const u8, inline_sid, sid_len);
            let label = TOKEN_MANDATORY_LABEL {
                Label: SID_AND_ATTRIBUTES {
                    Sid: inline_sid as PSID,
                    Attributes: SE_GROUP_INTEGRITY,
                },
            };
            std::ptr::write(buffer_ptr as *mut TOKEN_MANDATORY_LABEL, label);
        }
        let applied = unsafe {
            SetTokenInformation(
                restricted_token.0,
                TokenIntegrityLevel,
                buffer_ptr as *const c_void,
                total_bytes as u32,
            )
        };
        if applied == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!(
                "SetTokenInformation(TokenIntegrityLevel=Low) failed (win32={error})"
            ));
        }
    }

    Ok(restricted_token)
}
