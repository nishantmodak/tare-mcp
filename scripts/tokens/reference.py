"""Compare local encoding of the generated synthetic text with OpenAI tiktoken."""
import json
from statistics import median
import sys
import tiktoken

samples = json.load(sys.stdin)
if not samples:
    raise ValueError("no samples")
for key in ("cl100k_base", "o200k_base"):
    enc = tiktoken.get_encoding(key)
    actual = [len(enc.encode_ordinary(s["text"])) for s in samples]
    errors = [abs(s[key] - n) for s, n in zip(samples, actual)]
    percent = [100 * e / n for e, n in zip(errors, actual) if n]
    print(key, len(samples), "samples", "median/worst absolute", median(errors), max(errors),
          "median/worst percentage", median(percent), max(percent))
    if any(errors):
        raise SystemExit(f"Encoding mismatch for {key} at sample {errors.index(max(errors))}")
