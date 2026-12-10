import sys
from pathlib import Path

# The modal/ modules, as app.py imports them.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
