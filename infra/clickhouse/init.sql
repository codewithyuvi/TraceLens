CREATE DATABASE IF NOT EXISTS llm_obs;

CREATE TABLE IF NOT EXISTS llm_obs.traces
(
    trace_id      String,
    project_id    String,
    name          String,
    user_id       Nullable(String),
    session_id    Nullable(String),
    input         String,
    output        String,
    metadata      String,
    tags          Array(String),
    status        LowCardinality(String) DEFAULT 'ok',
    total_tokens  UInt32 DEFAULT 0,
    latency_ms    Float64 DEFAULT 0,
    timestamp     DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (project_id, timestamp, trace_id);

CREATE TABLE IF NOT EXISTS llm_obs.observations
(
    span_id         String,
    trace_id        String,
    project_id      String,
    parent_span_id  Nullable(String),
    type            LowCardinality(String), -- 'span' | 'generation' | 'tool' | 'retrieval'
    name            String,
    model           Nullable(String),
    input           String,
    output          String,
    metadata        String,
    prompt_tokens   UInt32 DEFAULT 0,
    completion_tokens UInt32 DEFAULT 0,
    total_tokens    UInt32 DEFAULT 0,
    status          LowCardinality(String) DEFAULT 'ok',
    start_time      DateTime64(3, 'UTC'),
    end_time        DateTime64(3, 'UTC'),
    latency_ms      Float64 DEFAULT 0
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(start_time)
ORDER BY (project_id, trace_id, start_time, span_id);

