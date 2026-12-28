import { Kafka, Partitioners } from "kafkajs";

const brokers = (process.env.KAFKA_BROKERS || "localhost:9092").split(",");
const topic = process.env.KAFKA_TRACE_TOPIC || "llm-traces";

const kafka = new Kafka({
  clientId: "llm-obs-ingest-api",
  brokers,
});

// Kafka's standard way of picking a partition from the key, the same one the worker uses when it
// replays dead letters, so a trace's events always land on the same partition
const producer = kafka.producer({ createPartitioner: Partitioners.DefaultPartitioner });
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

  await producer.send({
    topic,
    // Wait until every in-sync copy has the events before answering the SDK. Already the
    // library's default; set so it is not lowered by accident.
    acks: -1,
    messages: toMessages(projectId, events),
  });
}

// Kafka sends all messages with the same key to the same partition, and one worker reads each
// partition in order. Keying by trace id keeps a trace's events together and in order, while
// different traces spread over the partitions and so over the workers.
export function toMessages(
  projectId: string,
  events: Array<{ kind: string; data: Record<string, unknown> }>,
) {
  return events.map((event) => ({
    key: String(event.data.traceId || projectId),
    value: JSON.stringify({
      projectId,
      kind: event.kind,
      data: event.data,
    }),
  }));
}

// Close the producer, for scripts that end
export async function disconnectKafka() {
  if (isConnected) {
    await producer.disconnect();
    isConnected = false;
  }
}
