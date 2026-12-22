use windows::Win32::{
    Foundation::RPC_E_CHANGED_MODE,
    System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
};

pub struct ComApartment {
    uninitialize: bool,
}

impl ComApartment {
    pub fn enter() -> windows::core::Result<Self> {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr.is_ok() {
            Ok(Self { uninitialize: true })
        } else if hr == RPC_E_CHANGED_MODE {
            Ok(Self {
                uninitialize: false,
            })
        } else {
            Err(windows::core::Error::from_hresult(hr))
        }
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.uninitialize {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ComApartment;
    use windows::Win32::{
        Foundation::{S_FALSE, S_OK},
        Graphics::Imaging::{CLSID_WICImagingFactory, IWICImagingFactory},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
    };

    #[test]
    fn reuses_existing_sta_thread_without_unbalanced_uninitialize() {
        std::thread::spawn(|| unsafe {
            assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
            {
                let apartment = ComApartment::enter().expect("reuse existing STA apartment");
                assert!(!apartment.uninitialize);
                let _factory: IWICImagingFactory =
                    CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)
                        .expect("create WIC factory inside STA");
            }
            assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_FALSE);
            CoUninitialize();
            CoUninitialize();
        })
        .join()
        .unwrap();
    }

    #[test]
    fn initializes_and_uninitializes_mta_on_fresh_thread() {
        std::thread::spawn(|| unsafe {
            {
                let apartment = ComApartment::enter().expect("enter MTA apartment");
                assert!(apartment.uninitialize);
            }
            assert_eq!(CoInitializeEx(None, COINIT_APARTMENTTHREADED), S_OK);
            CoUninitialize();
        })
        .join()
        .unwrap();
    }
}
