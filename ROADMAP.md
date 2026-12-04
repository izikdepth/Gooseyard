# Roadmap

## 1. Stream generated code while AI writes

Make it possible to stream AI-generated source code into the workspace in real time, instead of waiting for the complete response before displaying the files.

### Planned work

- Stream provider response chunks to the backend
- Update files incrementally in the workspace
- Preserve a clear visual distinction between streamed content and saved code
- Handle stream cancellation, interruption, and provider errors
- Add tests for streaming, partial updates, and recovery

---

## 2. Logging

Add application and audit logging for important backend and frontend events.

### Planned work

- Add structured, environment-configurable backend logs
- Record provider, generation, test, review, and deployment lifecycle events
- Add frontend diagnostics for recoverable errors and user-visible failures
- Include correlation IDs for tracing events across frontend and backend
- Define log retention, redaction, and privacy practices

---

## 3. User metric capturing

Add privacy-conscious metrics to understand Gooseyard usage and platform growth.

### Planned work

- Capture unique users without storing unnecessary personal information
- Track contracts created, tested, reviewed, and deployed
- Track successful and failed operations by stage
- Provide aggregate usage dashboards and exports
- Support opt-out and document the data collected

---

## Future items

Additional roadmap items will be added here as Gooseyard evolves.
