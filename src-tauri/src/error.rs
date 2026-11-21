use serde::{Serialize, Serializer};

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug)]
pub enum AppError {
    /// 直接展示给用户的业务错误
    Message(String),
    IO(std::io::Error),
    JSON(serde_json::Error),
    HTTP(reqwest::Error),
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AppError::Message(m) => write!(f, "{m}"),
            AppError::IO(e) => write!(f, "IO 错误: {e}"),
            AppError::JSON(e) => write!(f, "JSON 错误: {e}"),
            AppError::HTTP(e) => write!(f, "网络请求失败: {e}"),
        }
    }
}

impl std::error::Error for AppError {}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::IO(e)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::JSON(e)
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        AppError::HTTP(e)
    }
}

impl From<String> for AppError {
    fn from(e: String) -> Self {
        AppError::Message(e)
    }
}

impl From<&str> for AppError {
    fn from(e: &str) -> Self {
        AppError::Message(e.to_string())
    }
}

#[macro_export]
macro_rules! app_err {
    ($($arg:tt)*) => { $crate::error::AppError::Message(format!($($arg)*)) };
}
