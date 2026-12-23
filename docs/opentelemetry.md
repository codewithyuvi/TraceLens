# Sending traces with OpenTelemetry

Apps in any language can send traces to TraceLens with the standard OpenTelemetry packages.
JavaScript and Python apps can also use the TraceLens SDKs in `packages/sdk` and `packages/sdk-python`, which are simpler to set up and can fetch prompts.

## Settings

Every OpenTelemetry SDK reads these settings. Use your project's API key from the **API keys** page.

```bash
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4000/v1/otel/v1/traces
OTEL_EXPORTER_OTLP_TRACES_HEADERS=x-api-key=tl_your_key
OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=http/protobuf
```

- Send over **HTTP**, as protobuf or JSON. gRPC is not supported.
- `Authorization: Bearer tl_your_key` works too, for tools that can only set that header.
- Compressed exports (gzip) are fine.

## Python example

```bash
pip install opentelemetry-sdk opentelemetry-exporter-otlp-proto-http openinference-instrumentation-openai openai
```

```python
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.resources import Resource
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from openinference.instrumentation.openai import OpenAIInstrumentor

provider = TracerProvider(resource=Resource.create({"service.name": "my-app"}))
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))  # uses the settings above
trace.set_tracer_provider(provider)
OpenAIInstrumentor().instrument(tracer_provider=provider)

from openai import OpenAI
answer = OpenAI().chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "What is Kafka?"}],
)

provider.shutdown()  # sends what is left before the app ends
```

Every OpenAI call then shows up in TraceLens with its messages, answer, tokens, time and cost.

## How spans become traces

- A span with no parent becomes a **trace**. Its other spans become its **steps**.
- A span with a model name is an **AI call** step, so its tokens count towards cost.
- Spans marked as tools or retrievals (`openinference.span.kind`) become tool and retrieval steps.
- A failed span is marked as an error, with its error message as the output.
- Other attributes are kept as metadata. Secrets and emails are removed, as for SDK traces.

TraceLens reads the attribute names of these tracing libraries:

| Library | Languages |
|---|---|
| OpenInference | Python, JavaScript, Java |
| OpenLLMetry | Python, JavaScript, Go, Ruby |
| OpenTelemetry `gen_ai.*` names | Any |
| Vercel AI SDK | JavaScript |

## Trace details

Set these attributes on any span of a trace:

| Attribute | Shown as |
|---|---|
| `tracelens.trace.name` | Trace name (otherwise the root span's name) |
| `tracelens.user.id` or `user.id` | User |
| `tracelens.session.id` or `session.id` | Session |
| `tracelens.tags` | Tags (a list of strings) |

## Limits

- At most 5,000 spans and 10 MB per export. Exporters send 512 spans at a time by default.
- A trace appears once its root span arrives. If the root span is never sent (for example, it belongs to another service that does not send to TraceLens), its steps are stored but no trace is shown.
- Prompt fetching is not part of OpenTelemetry. Apps in other languages can call `GET /v1/prompts/<name>` with the `x-api-key` header.
