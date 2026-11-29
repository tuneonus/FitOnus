"""Default Gemini models for live evaluation runs.

They match the models the backend uses (`backend/.env.example` GEMINI_MODEL / GEMINI_FALLBACK_MODEL). The older
gemini-2.5 models return MODEL_NOT_FOUND. GEMINI_MODEL / GEMINI_FALLBACK_MODEL in the environment still override them.
"""

DEFAULT_EVAL_PRIMARY_MODEL = "gemini-3.5-flash-lite"
DEFAULT_EVAL_FALLBACK_MODEL = "gemini-3.1-flash-lite"
