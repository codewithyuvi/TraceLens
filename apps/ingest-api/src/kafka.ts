import { Kafka } from "kafkajs";

const brokers = (process.env.KAFKA_BROKERS || "localhost:9092").split(",");
const topic = process.env.KAFKA_TRACE_TOPIC || "llm-traces";

const kafka = new Kafka({
  clientId: "llm-obs-ingest-api",
  brokers,
});

const producer = kafka.producer();
let isConnected = false;

// Connect the Kafka producer once and reuse it
export async function connectKafka() {
  if (!isConnected) {
    await producer.connect();
    isConnected = true;
    console.log(
      `[ingest-api] Kafka producer connected to ${brokers.join(", ")}`,
    );
  }
}

// Publish an array of trace/observation events to Kafka
export async function publishEvents(
  projectId: string,
  events: Array<{ kind: string; data: Record<string, unknown> }>,
) {
  await connectKafka();

  const messages = events.map((event) => ({
    key: String(event.data.traceId || projectId),
    value: JSON.stringify({
      projectId,
      kind: event.kind,
      data: event.data,
    }),
  }));

  await producer.send({
    topic,
    // Wait until every in-sync copy has the events before answering the SDK. Already the
    // library's default; set so it is not lowered by accident.
    acks: -1,
    messages,
  });
}
