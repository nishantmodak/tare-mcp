# Token counting benchmark

Run from the repository root with Node.js 22.12+ and dependencies from `pnpm install --frozen-lockfile`. All fixtures are synthetic. No MCP server or model session is involved.

```sh
node --import tsx scripts/tokens/bench.ts > offline.json
```

## Offline results

Measured on the 0.9.1 branch with `gpt-tokenizer@4.1.2`. Catalog rows include the programmatic server metadata. Each result row shows the incremental cost of replacing a single period with the result. The heuristic rounds up per payload before subtraction.

| Input | cl100k_base | o200k_base | Claude heuristic |
| --- | ---: | ---: | ---: |
| 2 tools | 357 | 355 | 395 |
| 100 tools | 17,017 | 16,917 | 18,819 |
| 10 nested object/array levels | 463 | 463 | 510 |
| 60 inline examples | 2,032 | 2,031 | 2,236 |
| Two 80-field output schemas | 5,041 | 5,039 | 5,547 |
| Multilingual catalog | 1,047 | 1,004 | 1,154 |
| JSON result | 867 | 868 | 953 |
| Log result | 1,798 | 1,798 | 1,977 |
| Serialized structured MCP result | 630 | 632 | 693 |
| Multilingual result with literal delimiter | 899 | 624 | 989 |

Changing the encoding saved 275 tokens on the multilingual result and none on logs. The shape of the tool definition mattered even more in the output schema example. Counting the serialized OpenAI definitions with o200k gave 5,002 tokens. The serialized Anthropic definitions gave 294 with the same encoding because they omit output schemas. Those two numbers illustrate the payload difference only.

### Verify text encodings

This optional check uses [OpenAI tiktoken](https://github.com/openai/tiktoken). The first run downloads public vocabulary files. Run in a virtual environment.

```sh
python -m pip install tiktoken==0.14.0
node --import tsx scripts/tokens/bench.ts --samples | python scripts/tokens/reference.py
```

| Encoding | Text samples | Median absolute error | Worst absolute error | Median percentage error | Worst percentage error |
| --- | ---: | ---: | ---: | ---: | ---: |
| cl100k_base | 347 | 0 | 0 | 0% | 0% |
| o200k_base | 347 | 0 | 0 | 0% | 0% |

Samples include metadata, individual tools, both providers' serialized definitions, the placeholder and results. They include repeated text. Each comparison uses `encode_ordinary` on exactly the same text. This checks the local encoders only. **No provider was queried for these results.** Provider error, including Claude heuristic error, is unmeasured. Offline JSON keeps `reference`, `errors` and `summary` null.

## Optional provider comparison

Use an authorized key in the environment and a model available to that account. Each command makes 17 requests to the selected counting endpoint with synthetic data. Use a dated model ID if available and record the run date and Git revision alongside the output.

```sh
# OPENAI_API_KEY
node --import tsx scripts/tokens/bench.ts --model openai:gpt-5.4 > openai.json
# ANTHROPIC_API_KEY
node --import tsx scripts/tokens/bench.ts --model anthropic:claude-sonnet-4-6 > anthropic.json
```

- Six catalogs each use the same pair of requests as [the CLI](../../README.md#count-a-model-request). The reference is the increase in reported input tokens when tools are added. `catalog` compares the full Tare catalog against this delta, including the difference in scope. The corresponding `openai-definitions` or `anthropic-definitions` group compares only the projected definitions serialized separately. Neither local method reproduces the provider's internal framing.
- Four `result-delta` rows share a baseline tool exchange. Only the text of the result changes. Structured data is sent as JSON text. The reference is the increase over the placeholder exchange. This isolates result text from the fixed tool call.
- Each row includes absolute error in tokens and `100 × absolute error / reference`. A zero reference produces a null percentage. `summary` reports sample count, median and worst error by group and local method, excluding missing values. Only the selected provider's definitions get a reference. A failed request aborts the run.

These fixtures can reveal regressions or a poor estimate on one workload. They cannot establish a universal conversion ratio, billing accuracy or total cost per successful task.
