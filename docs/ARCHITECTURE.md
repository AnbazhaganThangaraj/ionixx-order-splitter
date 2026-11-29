# Architecture

High-level design (HLD) shows the system and its main parts; low-level design (LLD) shows
how a request moves through the code and how the classes depend on each other. Diagrams
are written in [Mermaid](https://mermaid.js.org/) and render directly on GitHub. They
describe the code in `src/` as it is; the last section is a **proposed** production
target, not implemented here.

- [Colour key](#colour-key)
- [HLD 1 — System context](#hld-1--system-context)
- [HLD 2 — Components and layers](#hld-2--components-and-layers)
- [LLD 1 — Request pipeline](#lld-1--request-pipeline)
- [LLD 2 — Creating an order (sequence)](#lld-2--creating-an-order-sequence)
- [LLD 3 — Classes and interfaces](#lld-3--classes-and-interfaces)
- [LLD 4 — Order calculation](#lld-4--order-calculation)
- [LLD 5 — Execution time](#lld-5--execution-time)
- [LLD 6 — Error handling](#lld-6--error-handling)
- [Proposed production architecture](#proposed-production-architecture)

## Colour key

The same colours mean the same thing in every diagram below.

```mermaid
flowchart LR
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    a["Outside the service<br/>partners, platform"]:::ext
    b["HTTP layer<br/>routes, middleware, controller"]:::http
    c["Business logic<br/>services"]:::core
    d["Interface (port)"]:::port
    e["Implementation<br/>storage, helpers"]:::impl
    f["Error response"]:::err
    g["Successful outcome"]:::ok
```

## HLD 1 — System context

A partner's backend calls the API over HTTPS. The service is a single Node.js process
with no external dependencies: state is in memory (the brief requires that data does not
survive a restart), and logs go to stdout.

```mermaid
flowchart LR
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    partner(["Partner backend<br/>robo-advisor"]):::ext
    reviewer(["Developer / reviewer"]):::ext
    orchestrator(["Docker / Kubernetes"]):::ext

    subgraph service["Order Splitter API · one Node.js process"]
        api["REST API<br/>/api/v1/orders"]:::http
        health["Health probes<br/>/health/live · /health/ready"]:::http
        docs["API docs<br/>/docs (Swagger UI)"]:::http
        memory[("In-memory state<br/>orders · idempotency keys<br/>rate-limit counters")]:::impl
    end

    env["Settings<br/>environment / .env"]:::impl
    stdout["stdout<br/>JSON logs + audit events"]:::impl

    partner -- "HTTPS · X-API-Key · JSON" --> api
    reviewer --> docs
    orchestrator -- "probes · SIGTERM" --> health
    env -- "validated at startup" --> service
    api --> memory
    service --> stdout
    style service fill:transparent,stroke:#185FA5,stroke-dasharray:3 3
```

**What to notice:** nothing outside the process is needed to run it — no database, cache
or queue — and every request and security event is a JSON line on stdout.

## HLD 2 — Components and layers

Business logic sits in the service layer and depends only on interfaces (ports). The
concrete implementations are created in one place, `src/app.ts` (the composition root),
so storage or scheduling can be replaced without touching the use cases.

```mermaid
flowchart TB
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    partner(["Partner backend"]):::ext

    subgraph L1["① HTTP layer · routes/ middlewares/ controllers/ validators/"]
        direction LR
        mw["Middlewares<br/>auth · rate limits · idempotency"]:::http
        ctrl["OrderController<br/>validate → command"]:::http
        eh["Error handler<br/>one JSON error format"]:::http
    end

    subgraph L2["② Business logic · services/"]
        svc["OrderService<br/>split · round · schedule · save"]:::core
    end

    subgraph L3["③ Interfaces"]
        direction LR
        p1["PortfolioCalculator"]:::port
        p2["MarketScheduler"]:::port
        p3["OrderRepository"]:::port
    end

    subgraph L4["④ Implementations · chosen in app.ts"]
        direction LR
        i1["OrderCalculator<br/>decimal.js"]:::impl
        i2["WeekdayMarketScheduler<br/>Luxon · MARKET_HOLIDAYS"]:::impl
        i3["InMemoryOrderRepository<br/>capped: MAX_STORED_ORDERS"]:::impl
    end

    derr["Order errors · errors/order.errors.ts<br/>not found 404 · not executable 422 · storage full 503"]:::err

    partner --> mw --> ctrl --> svc
    svc --> p1 & p2 & p3
    p1 -.-> i1
    p2 -.-> i2
    p3 -.-> i3
    svc -. throws .-> derr -. mapped by .-> eh
    style L1 fill:transparent,stroke:#185FA5,stroke-dasharray:3 3
    style L2 fill:transparent,stroke:#0F6E56,stroke-dasharray:3 3
    style L3 fill:transparent,stroke:#854F0B,stroke-dasharray:3 3
    style L4 fill:transparent,stroke:#5F5E5A,stroke-dasharray:3 3
```

**What to notice:** arrows only point downwards. The service (②) knows the interfaces (③)
but not the classes behind them (④), so Postgres or an exchange calendar would be a new
box in ④ and a one-line change in `app.ts`. The idempotency store, clock and audit log
follow the same pattern (see [LLD 3](#lld-3--classes-and-interfaces)).

## LLD 1 — Request pipeline

Every request passes the global middlewares; `/api/v1/orders` adds the rate limits and
authentication. The body is parsed only on `POST`, **after** rate limiting and
authentication, so anonymous or throttled clients cannot make the server parse a body.
Any error at any step goes to the single error handler.

**1a — Every request** (`src/app.ts`, `middlewares/security` and `middlewares/request`)

```mermaid
flowchart LR
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    req(["Request"]):::ext --> sec["Security headers<br/>helmet, strict CSP"]:::http
    sec --> drain["Connection drain<br/>while shutting down"]:::http
    drain --> rid["Request id<br/>X-Request-Id"]:::http
    rid --> timer["Response-time log<br/>starts the timer"]:::http
    timer --> which{"Path?"}:::http
    which -- "/health/*" --> healthR["Health router"]:::ok
    which -- "/docs" --> docsR["Docs router<br/>Swagger UI"]:::ok
    which -- "/api/v1/orders" --> orders["Orders API<br/>see 1b"]:::core
    which -- "anything else" --> nf["404 NOT_FOUND"]:::err
```

**1b — The orders API** (`routes/order.routes.ts`, `middlewares/rate-limit`, `auth`,
`idempotency`)

```mermaid
flowchart TD
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    start(["/api/v1/orders<br/>Cache-Control: no-store"]):::http --> ipl{"Per-IP limit<br/>counts failed auth only"}:::http
    ipl -- ok --> auth{"API key<br/>vs SHA-256 hashes"}:::http
    auth -- "ok: partnerId" --> pql{"Partner quota"}:::http
    pql -- ok --> method{"Method?"}:::http

    method -- GET --> getC["OrderController<br/>list / getById"]:::ok
    method -- POST --> rj{"jsonBody<br/>JSON? ≤ 100 kb?"}:::http
    rj -- ok --> idem{"Idempotency-Key?"}:::http
    idem -- "new or none" --> create["OrderController.create"]:::ok
    idem -- "seen before" --> replay["Stored 201 replayed<br/>Idempotent-Replayed: true"]:::ok

    ipl -- "too many failures" --> e429a["429 RATE_LIMITED"]:::err
    auth -- "missing / invalid" --> e401["401 UNAUTHORIZED"]:::err
    pql -- "over quota" --> e429b["429 PARTNER_QUOTA_EXCEEDED"]:::err
    method -- other --> e405["405 + Allow"]:::err
    rj -- "not JSON / bad / too big" --> e4xx["415 · 400 INVALID_JSON · 413"]:::err
    idem -- "in progress / other body" --> eidem["409 · 422"]:::err

    e429a & e401 & e429b & e405 & e4xx & eidem --> eh["errorHandler<br/>{ error: { code, message, details }, requestId }"]:::err
```

**What to notice:** the cheap checks come first. A request is rate-limited and
authenticated before its body is read, and every failure (red) ends in the same error
handler, so all errors share one shape. Each response, success or error, writes one log
line with `durationMs` when it finishes.

## LLD 2 — Creating an order (sequence)

The happy path of `POST /api/v1/orders` with an `Idempotency-Key`, after the middlewares
above have authenticated the partner.

```mermaid
sequenceDiagram
    autonumber
    box rgb(238,237,254) Outside
        participant P as Partner
    end
    box rgb(230,241,251) HTTP layer
        participant MW as Middlewares
        participant I as Idempotency
        participant C as OrderController
    end
    box rgb(225,245,238) Business logic
        participant S as OrderService
        participant K as Calculator
        participant M as Scheduler
    end
    box rgb(241,239,232) Storage and logging
        participant IS as IdempotencyStore
        participant R as OrderRepository
        participant A as AuditLog
    end

    P->>MW: POST /api/v1/orders + X-API-Key + Idempotency-Key
    MW->>MW: rate limits, authenticate (partnerId), parse JSON
    MW->>I: request
    I->>IS: begin(partnerId:key, fingerprint(body))
    IS-->>I: started
    I->>C: next()
    C->>C: validate body -> CreateOrderCommand
    C->>S: createOrder(partnerId, command)
    S->>K: calculate(totalAmount, portfolio)
    K-->>S: lines, totals, warnings, untradableLines
    alt every line rounds down to zero shares
        rect rgb(252,235,235)
            S-->>C: throw OrderNotExecutableError
            C-->>P: 422 ORDER_NOT_EXECUTABLE (via error handler)
            I->>IS: release(key)
        end
    else at least one line trades
        rect rgb(234,243,222)
            S->>M: nextExecution(clock.now())
            M-->>S: executeAt, timeZone, reason
            S->>R: save(order)
            Note over S,R: rejects with StorageFullError (503) once MAX_STORED_ORDERS are stored
            S->>A: record("order.created", ids only)
            S-->>C: Order
            C-->>P: 201 Created + Location + order JSON
            I->>IS: complete(key, response) for replays
        end
    end
    Note over P,A: one access log line with durationMs when the response finishes
```

**What to notice:** the idempotency key is claimed before any work and settled after the
response — stored on success (green), released on failure (red) so the partner can fix
the body and retry with the same key.

## LLD 3 — Classes and interfaces

The service and controller depend on interfaces, never on concrete classes, which is
what lets tests use simple hand-written fakes and lets a database or exchange calendar
replace the POC implementations.

```mermaid
classDiagram
    direction TB

    namespace HTTP {
        class OrderController {
            -service: OrderUseCases
            +create(req, res)
            +list(req, res)
            +getById(req, res)
        }
    }
    namespace BusinessLogic {
        class OrderUseCases {
            <<interface>>
            +createOrder(partnerId, command) Order
            +getOrder(partnerId, orderId) Order
            +listOrders(partnerId, query) OrderPage
        }
        class OrderService {
            -deps: OrderServiceDependencies
        }
    }
    namespace Interfaces {
        class PortfolioCalculator {
            <<interface>>
            +calculate(input) OrderCalculation
        }
        class MarketScheduler {
            <<interface>>
            +nextExecution(requestedAt) OrderExecution
        }
        class OrderRepository {
            <<interface>>
            +save(order)
            +findById(partnerId, orderId) Order
            +list(filter) OrderPage
        }
        class IdempotencyStore {
            <<interface>>
            +begin(scope, requestHash) BeginResult
            +complete(scope, response)
            +release(scope)
        }
        class Clock {
            <<interface>>
            +now() Date
        }
        class AuditLog {
            <<interface>>
            +record(event, details)
        }
    }
    namespace Implementations {
        class OrderCalculator {
            -options: OrderCalculatorOptions
        }
        class WeekdayMarketScheduler {
            -hours: MarketHours
            -holidays: Set
        }
        class InMemoryOrderRepository {
            -orders: Map
            -idsByPartner: Map
            -idsByPartnerAndType: Map
            -maxOrders: number
        }
        class InMemoryIdempotencyStore {
            -records: Map
            -ttlMs: number
            -maxRecords: number
        }
    }
    namespace Errors {
        class DomainError {
            <<abstract>>
        }
        class OrderNotFoundError
        class OrderNotExecutableError
        class StorageFullError
    }

    OrderController --> OrderUseCases
    OrderUseCases <|.. OrderService
    OrderService --> PortfolioCalculator
    OrderService --> MarketScheduler
    OrderService --> OrderRepository
    OrderService --> Clock
    OrderService --> AuditLog
    OrderService ..> DomainError : throws
    PortfolioCalculator <|.. OrderCalculator
    MarketScheduler <|.. WeekdayMarketScheduler
    OrderRepository <|.. InMemoryOrderRepository
    IdempotencyStore <|.. InMemoryIdempotencyStore
    DomainError <|-- OrderNotFoundError
    DomainError <|-- OrderNotExecutableError
    DomainError <|-- StorageFullError
    InMemoryOrderRepository ..> StorageFullError : throws

    style OrderController fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    style OrderUseCases fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style OrderService fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    style PortfolioCalculator fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style MarketScheduler fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style OrderRepository fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style IdempotencyStore fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style Clock fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style AuditLog fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    style OrderCalculator fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    style WeekdayMarketScheduler fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    style InMemoryOrderRepository fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    style InMemoryIdempotencyStore fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    style DomainError fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    style OrderNotFoundError fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    style OrderNotExecutableError fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    style StorageFullError fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
```

**What to notice:** every amber (interface) box has a grey (implementation) box behind
it, and the green service only points at amber boxes. That is the dependency-inversion
principle in one picture, and it is why tests can swap in fakes for the clock, storage
and calculator.

## LLD 4 — Order calculation

`OrderCalculator` composes three pure functions. All arithmetic uses `decimal.js`;
rounding is always explicit.

```mermaid
flowchart TD
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    input(["totalAmount + portfolio<br/>Decimal values"]):::http --> split["① splitAmount · amount-splitter.ts<br/>each line = total × pct ÷ 100, rounded DOWN to cents<br/>leftover cents → largest remainders"]:::core
    split --> perLine{"for each stock"}:::core
    perLine --> price["② resolvePrice · price-resolver.ts<br/>partner marketPrice, else DEFAULT_STOCK_PRICE"]:::core
    price --> qty["③ calculateQuantity · quantity-calculator.ts<br/>quantity = amount ÷ price, rounded DOWN to QUANTITY_PRECISION<br/>estimatedValue = quantity × price · residual = amount − value"]:::core
    qty --> zero{"quantity = 0?"}:::core
    zero -- yes --> warn["warning + untradableLines"]:::port
    zero -- no --> line["OrderLine"]:::core
    warn --> line
    line --> totals["totals: allocated · estimatedValue · residual"]:::core
    totals --> rule{"every line untradable?"}:::core
    rule -- yes --> reject["422 ORDER_NOT_EXECUTABLE<br/>nothing stored"]:::err
    rule -- no --> accept["order scheduled and stored · 201"]:::ok
```

**What to notice:** money is rounded down twice — to cents when splitting, to the
configured precision when buying shares — so the order never spends more than it was
given, and the lines always add up to the exact total.

## LLD 5 — Execution time

`WeekdayMarketScheduler` decides in the exchange's time zone (default New York,
09:30–16:00), so the result is correct whatever the server's or partner's time zone and
across daylight-saving changes. A trading day is a weekday not listed in
`MARKET_HOLIDAYS`; early closes are not modelled.

```mermaid
flowchart TD
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    t(["Request time"]):::ext --> tz["Convert to the exchange's time zone<br/>Luxon, daylight-saving aware"]:::core
    tz --> wd{"Monday–Friday?"}:::core
    wd -- no --> wk["Next trading day at open<br/>WEEKEND"]:::port
    wd -- yes --> hol{"In MARKET_HOLIDAYS?"}:::core
    hol -- yes --> hd["Next trading day at open<br/>MARKET_HOLIDAY"]:::port
    hol -- no --> beforeOpen{"Before open?"}:::core
    beforeOpen -- yes --> today["Today at open<br/>BEFORE_MARKET_OPEN"]:::port
    beforeOpen -- no --> beforeClose{"Before close?"}:::core
    beforeClose -- yes --> now["Immediately<br/>MARKET_OPEN"]:::ok
    beforeClose -- "no (at or after close)" --> next["Next trading day at open<br/>AFTER_MARKET_CLOSE"]:::port
```

**What to notice:** only `MARKET_OPEN` (green) executes now; every other outcome (amber)
waits for the next opening bell, skipping weekends and holidays.

## LLD 6 — Error handling

Errors are created where they happen and presented in one place. Business rules raise
domain errors with no HTTP knowledge; the edge maps them. Failures outside any request
are handled at process level.

```mermaid
flowchart LR
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    subgraph sources["Where errors come from"]
        v["Validation · Zod<br/>ValidationError"]:::http
        mws["Middlewares · AppError<br/>401 · 405 · 409 · 415 · 422 · 429"]:::http
        bp["Body parser<br/>bad JSON, too large, encoding"]:::http
        d["OrderService / OrderRepository<br/>DomainError"]:::core
        bug["Unexpected exception"]:::impl
    end

    subgraph handler["errorHandler · one place"]
        a1["AppError → its status and code"]:::err
        a2["DomainError → domain-error.mapper<br/>not found 404 · not executable 422 · storage full 503"]:::err
        a3["Body-parser error → http-client-error.ts<br/>400 · 413 · 415"]:::err
        a4["Anything else → logged with stack<br/>generic 500 INTERNAL_ERROR"]:::err
    end

    v --> a1
    mws --> a1
    d --> a2
    bp --> a3
    bug --> a4
    a1 & a2 & a3 & a4 --> body(["{ error: { code, message, details }, requestId }"]):::ext

    subgraph proc["Process level · server.ts"]
        ur["unhandledRejection /<br/>uncaughtException"]:::impl --> fatal["fatal log · readiness 503<br/>drain 3 s · exit 1"]:::err
        le["Listen error<br/>e.g. port in use"]:::impl --> exit1["fatal log · exit 1"]:::err
        sig["SIGTERM / SIGINT"]:::ext --> graceful["readiness 503 · wait SHUTDOWN_DELAY_MS<br/>finish in-flight · exit 0<br/>force after SHUTDOWN_TIMEOUT_MS"]:::ok
    end
    style sources fill:transparent,stroke:#185FA5,stroke-dasharray:3 3
    style handler fill:transparent,stroke:#A32D2D,stroke-dasharray:3 3
    style proc fill:transparent,stroke:#5F5E5A,stroke-dasharray:3 3
```

**What to notice:** four kinds of error, one exit. Clients always get the same JSON shape
with a `requestId` that matches the server log, and internal details never leave the
server.

## Proposed production architecture

Not implemented: how the same design would run for real. Each change plugs into an
existing port, so the use cases stay the same.

```mermaid
flowchart LR
    classDef http fill:#E6F1FB,stroke:#185FA5,color:#0C447C
    classDef core fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-width:2px
    classDef port fill:#FAEEDA,stroke:#854F0B,color:#633806,stroke-dasharray:4 3
    classDef impl fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef ext fill:#EEEDFE,stroke:#534AB7,color:#3C3489
    classDef err fill:#FCEBEB,stroke:#A32D2D,color:#791F1F
    classDef ok fill:#EAF3DE,stroke:#3B6D11,color:#27500A
    partner(["Partner backends"]):::ext -- "HTTPS · mTLS or OAuth2" --> gw["API gateway / load balancer<br/>TLS · WAF · rate limits"]:::ext
    gw --> api1["Order Splitter<br/>instance 1"]:::core
    gw --> api2["Order Splitter<br/>instance N"]:::core

    subgraph data["Shared state"]
        pg[("PostgreSQL<br/>orders · OrderRepository")]:::impl
        redis[("Redis<br/>idempotency keys · rate limits")]:::impl
    end

    subgraph external["External services"]
        md["Market data feed<br/>price provider"]:::ext
        cal["Exchange calendar<br/>MarketScheduler"]:::ext
        broker["Broker / exchange"]:::ext
    end

    api1 & api2 --> pg
    api1 & api2 --> redis
    api1 & api2 --> md
    api1 & api2 --> cal
    api1 & api2 -- "outbox" --> q[["Queue / scheduler<br/>e.g. SQS, EventBridge"]]:::impl
    q -- "at executeAt" --> worker["Execution worker"]:::core --> broker
    broker -- "fills · rejections" --> worker
    worker -- "status updates · webhooks" --> partner

    api1 & api2 -.-> obs["Logs · metrics · traces<br/>audit store · alerts"]:::impl
    style data fill:transparent,stroke:#5F5E5A,stroke-dasharray:3 3
    style external fill:transparent,stroke:#534AB7,stroke-dasharray:3 3
```

**What to notice:** the service itself barely changes. PostgreSQL, Redis and the exchange
calendar slot in behind the interfaces from HLD 2, and actually sending orders is a new
worker fed by a queue.
