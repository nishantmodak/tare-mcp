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

Samples include metadata, individual tools, both providers' serialized definitions, the placeholder and results. They include repeated text. Each comparison uses `encode_ordinary` on exactly the same text. This checks the local encoders only. Offline JSON keeps `reference`, `errors` and `summary` null.

## Provider results

Measured on 2026-12-17 with the fixtures and counting code at `9962156`. In each fixture table, the provider delta is the number of additional input tokens returned by the endpoint. The other columns show the absolute difference in tokens and the absolute percentage error. The model IDs are the IDs sent in the request. Provider behavior can change.

### GPT-5.4 (`gpt-5.4`)

The o200k count matched the provider on the four result changes. For the six catalogs, the median absolute percentage error was 170.7%. Even serializing the projected definitions on their own gave a median error of 152.2%.

Adding two 80-field output schemas changed the o200k catalog by 4,684 tokens. Tare sent the schemas in `output_schema`. The [input token endpoint](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count/) reported the same 142-token increment for both requests. This observation applies to this fixture and model. It says nothing about other clients, models or billing.

| Fixture | Provider delta | cl100k | o200k | Claude heuristic |
| --- | ---: | ---: | ---: | ---: |
| Catalog · small | 142 | 215 (151.4%) | 213 (150.0%) | 253 (178.2%) |
| Catalog · large | 6316 | 10,701 (169.4%) | 10,601 (167.8%) | 12,503 (198.0%) |
| Catalog · nested | 137 | 326 (238.0%) | 326 (238.0%) | 373 (272.3%) |
| Catalog · examples | 1865 | 167 (9.0%) | 166 (8.9%) | 371 (19.9%) |
| Catalog · outputHeavy | 142 | 4,899 (3,450.0%) | 4,897 (3,448.6%) | 5,405 (3,806.3%) |
| Catalog · multilingual | 367 | 680 (185.3%) | 637 (173.6%) | 787 (214.4%) |
| Result · json | 868 | 1 (0.1%) | 0 (0.0%) | 85 (9.8%) |
| Result · logs | 1798 | 0 (0.0%) | 0 (0.0%) | 179 (10.0%) |
| Result · structured | 632 | 2 (0.3%) | 0 (0.0%) | 61 (9.7%) |
| Result · multilingual | 624 | 275 (44.1%) | 0 (0.0%) | 365 (58.5%) |

| Input | Method | Median absolute | Worst absolute | Median % | Worst % |
| --- | --- | ---: | ---: | ---: | ---: |
| catalog | cl100k | 503.0 | 10,701 | 177.4% | 3,450.0% |
| catalog | o200k | 481.5 | 10,601 | 170.7% | 3,448.6% |
| catalog | Claude heuristic | 580.0 | 12,503 | 206.2% | 3,806.3% |
| openai-definitions | cl100k | 451.0 | 9,684 | 158.8% | 3,423.9% |
| openai-definitions | o200k | 429.5 | 9,584 | 152.2% | 3,422.5% |
| openai-definitions | Claude heuristic | 522.5 | 11,284 | 185.0% | 3,777.5% |
| result-delta | cl100k | 1.5 | 275 | 0.2% | 44.1% |
| result-delta | o200k | 0.0 | 0 | 0.0% | 0.0% |
| result-delta | Claude heuristic | 132.0 | 365 | 9.9% | 58.5% |

[All fixture counts and errors](results-2026-12-17.csv) include the separate provider-definition group. The same provider delta serves as reference for both the catalog and the projected definitions. The percentages include any difference in scope between payloads.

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
