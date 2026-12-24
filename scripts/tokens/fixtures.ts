import type { McpToolInput } from "../../src/index.js";

const list = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const lookup = (i: number) => ({
  name: "lookup_" + i,
  description: "Find incidents by project and status. Return up to 50 matches.",
  inputSchema: {
    type: "object",
    properties: {
      project: { type: "string", description: "Project slug, for example payments-prod." },
      status: { type: "string", enum: ["open", "closed"] },
      limit: { type: "integer", minimum: 1, maximum: 50 }
    },
    required: ["project"]
  }
});
let deep: unknown = { type: "string", description: "A trace identifier." };
for (let i = 0; i < 10; i++)
  deep = { type: "object", properties: { ["level_" + i]: { type: "array", items: deep } } };
const manyFields = Object.fromEntries(
  list(80, (i) => [
    "attribute_" + i,
    { type: "string", description: "Label for the selected dimension " + i }
  ])
);
export const catalogs: Record<string, McpToolInput[]> = {
  small: list(2, lookup),
  large: list(100, lookup),
  nested: [{ ...lookup(0), inputSchema: deep }],
  examples: [
    {
      ...lookup(0),
      description: list(
        60,
        (i) =>
          `Example ${i}. Query GET /services/${i}/errors?limit=30 after checking the UTC time range. Use a cursor for the next page.`
      ).join("\n")
    }
  ],
  outputHeavy: list(2, (i) => ({
    ...lookup(i),
    outputSchema: { type: "object", properties: manyFields }
  })),
  multilingual: [
    "障害の履歴を表示します。",
    "सभी घटनाएँ खोजें।",
    "查询服务的延迟和错误率。",
    "ابحث عن الأخطاء في السجلات",
    "Verifique a latência do serviço.",
    "ค้นหาบริการที่ล้มเหลว 🚦"
  ].map((description, i) => ({ ...lookup(i), description }))
};
export const results: Record<string, string> = {
  json: JSON.stringify({
    events: list(48, (i) => ({
      id: i,
      service: "payments",
      latencyMs: 12 + i,
      status: i % 5 ? "ok" : "error"
    }))
  }),
  logs: list(
    60,
    (i) =>
      `2026-01-01T12:00:${String(i).padStart(2, "0")}Z WARN request_id=abc-${i} GET /api/${i} 503 retry=true`
  ).join("\n"),
  structured: JSON.stringify({
    structuredContent: {
      columns: ["service", "timestamp", "latency_ms"],
      rows: list(60, (i) => ["checkout", 1700000000 + i, Math.round(i * 9.3)])
    },
    content: [{ type: "text", text: "60 rows returned." }]
  }),
  multilingual: "東京 🔎 त्रुटि Δ p99 마이크로초 ١٢٣ 中文 <|endoftext|>\n".repeat(25)
};
