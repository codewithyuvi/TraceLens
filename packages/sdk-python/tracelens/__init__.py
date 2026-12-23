"""TraceLens SDK for Python: send traces of your AI app to TraceLens."""

from ._openai import observe_openai
from .client import Observation, Prompt, Trace, TraceLens, TraceLensError, init

__all__ = ["TraceLens", "init", "Trace", "Observation", "Prompt", "TraceLensError", "observe_openai"]
__version__ = "0.1.0"
