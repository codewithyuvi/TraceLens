# Running Kafka safely

Kafka holds traces between the ingest API and the worker. The SDK counts a trace as sent once the ingest API answers, and the ingest API answers once Kafka confirms it has the trace. So a confirmed trace must not be lost, even if a Kafka machine dies.

## Locally: one broker

`docker-compose.yml` runs one Kafka broker, which keeps one copy of each event. That's fine on your own computer, but if its disk is lost, the traces still waiting in the queue are lost with it. Don't run production this way.

## In production: three copies

Run three brokers (or use a managed Kafka such as Amazon MSK, Confluent Cloud or Aiven), and set:

```bash
KAFKA_BROKERS="kafka-1:9092,kafka-2:9092,kafka-3:9092"
KAFKA_REPLICATION_FACTOR="3"    # Copies of each event, each on a different broker
KAFKA_MIN_INSYNC_REPLICAS="2"   # Copies that must be saved before Kafka confirms an event (the default for 3)
```

How the pieces work together:

- **3 copies:** each event is kept on three brokers.
- **2 needed to confirm:** Kafka confirms an event only once at least two brokers have it. If one broker dies, a copy is always left on another.
- **`acks=all`:** the ingest API, the worker's dead-letter sender and the replay command wait for that confirmation before treating an event as stored. If it doesn't come, the ingest API answers 500 and the SDK sends the event again later.
- **If two brokers are down,** Kafka stops confirming new events instead of keeping a single copy. The SDKs keep traces and retry until Kafka is back.

The worker creates the `llm-traces` and `llm-traces-dead-letter` topics with these settings when it starts.

On your brokers, also set these, so Kafka's own topics are as safe as yours:

```properties
default.replication.factor=3
min.insync.replicas=2
offsets.topic.replication.factor=3
transaction.state.log.replication.factor=3
transaction.state.log.min.isr=2
unclean.leader.election.enable=false
```

`infra/kafka/docker-compose.cluster.yml` is a working example with all of them.

## More workers: partitions

The `llm-traces` topic is split into partitions, 6 by default (`KAFKA_PARTITIONS`). Each partition is read by one worker at a time, so the number of partitions is the most workers that can share the work. Six suit up to six workers; set more before the topic is first created if you expect more.

The ingest API sends every event with its trace id as the key. Kafka sends all events with the same key to the same partition, and a worker reads a partition in order, so a trace's events are never split between workers or read out of order. Different traces spread over all the partitions.

Start more workers with the same settings and they share the partitions by themselves, through the Kafka group `llm-obs-worker-group`. If one stops, the others take over its partitions.

To check it, with the normal local Kafka running:

```bash
npm run kafka:partitions-test
```

It makes a 6-partition topic, starts two workers on it, sends 300 traces through the ingest API's code, and checks that both workers got work and that no trace was split or reordered:

```
worker A reads partitions 0, 1, 2
worker B reads partitions 3, 4, 5
Sent 1500 events for 300 traces in 5 requests
worker A read 710 events
worker B read 790 events
Traces split over partitions or workers: 0. Traces read out of order: 0. Events read: 1500
PASSED: two workers shared the load, and every trace's events stayed on one partition, in order.
```

## Topics made before the change

### Adding partitions

A topic keeps the partitions it was created with, so a `llm-traces` made before this setting has 1. The worker warns at startup:

```
[worker] Kafka topic "llm-traces" has 1 partition, not 6, so at most 1 worker can read it.
```

Add partitions on one of the brokers:

```bash
kafka-topics.sh --bootstrap-server localhost:9092 --alter --topic llm-traces --partitions 6
```

Partitions can be added but never removed. Adding them changes which partition a trace id lands on, so for a moment a trace that was being sent while you ran it could have events on two partitions, and be read slightly out of order. The worker saves each event by its id, so nothing is lost or doubled, but to be safe, add partitions while traffic is quiet.

### Adding copies

A topic also keeps the number of copies it was created with. If the worker made its topics while `KAFKA_REPLICATION_FACTOR` was 1, it warns at startup:

```
[worker] Kafka topic "llm-traces" keeps 1 copy of each event, not 3.
```

Add copies with Kafka's reassignment tool. Write `more-copies.json`:

```json
{"version": 1, "partitions": [
  {"topic": "llm-traces", "partition": 0, "replicas": [1, 2, 3]},
  {"topic": "llm-traces-dead-letter", "partition": 0, "replicas": [1, 2, 3]}
]}
```

Then run it on one of the brokers, and set the topics' `min.insync.replicas`:

```bash
kafka-reassign-partitions.sh --bootstrap-server localhost:9092 --reassignment-json-file more-copies.json --execute
kafka-configs.sh --bootstrap-server localhost:9092 --alter --entity-type topics --entity-name llm-traces --add-config min.insync.replicas=2
kafka-configs.sh --bootstrap-server localhost:9092 --alter --entity-type topics --entity-name llm-traces-dead-letter --add-config min.insync.replicas=2
```

## Check it yourself

Start the three-broker test cluster. It runs next to your normal Kafka, on ports 19092, 29092 and 39092:

```bash
docker compose -f infra/kafka/docker-compose.cluster.yml up -d
npm run kafka:failover-test
```

The test creates a topic with the worker's own code and sends numbered events for 20 seconds. Partway through, it stops the broker that leads the topic. It then reads the topic back and checks that every event Kafka confirmed is still there. Last, it stops a second broker and checks that Kafka no longer confirms new events. It starts the brokers again and deletes its topic at the end. A run looks like this:

```
Stopped broker 1, the topic's leader, after 845 confirmed events
Sent for 20s: 2800 confirmed, 0 not confirmed. New leader: broker 2
Read back 2800 events. Confirmed but missing: 0
With brokers 1 and 3 stopped, Kafka did not confirm the event (The request timed out)
PASSED: losing one broker lost no confirmed events, and with two lost Kafka confirmed nothing new.
```

Stop the cluster with `docker compose -f infra/kafka/docker-compose.cluster.yml down` (add `-v` to delete its data).
