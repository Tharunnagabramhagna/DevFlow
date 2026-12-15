# DevFlow | Delivery review

Clients define milestones. Developers submit evidence. The client decides on a specific revision. The last step in this release is an internal **Not sent** invoice preview.

## Run locally

Use Node.js 22 (CI) or 26 with npm and a fresh local PostgreSQL 17 database. Install dependencies with development packages included. Run commands from the repository root. The backend has its own lockfile.

```sh
npm ci --include=optional
npm ci --prefix backend
```

Use shell variables or create an untracked root `.env`. Replace the database placeholders with your local credentials and database name. Generate a random JWT secret with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Keep it private. Existing shell and backend environment settings take precedence, so check that both the API and Prisma point to your disposable database before migrating.

```dotenv
NODE_ENV=development
DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5432/devflow_local
JWT_SECRET=REPLACE_WITH_RANDOM_HEX
CLIENT_URL=http://localhost:3000
PORT=3001
AI_PROVIDER=disabled
```

Leave `VITE_API_BASE_URL`, `VITE_BACKEND_URL` and external integration credentials unset. Start PostgreSQL before running these commands. No seed data or provider keys are needed.

```sh
npm run db:generate
npm run db:migrate:deploy
npm run dev:all
```

Open [DevFlow](http://localhost:3000). Vite proxies `/api` to Express on port 3001.

## Demo in two sessions

1. Register a client in one browser profile and a developer in a separate profile or private window. Keep both signed in.
2. As the client, create a project, select the currency and invite the developer by their registered email. As the developer, refresh Projects and choose **Join project**. The invitation appears in the app.
3. Refresh the client's project. Create two similarly named milestones with real amounts and one acceptance criterion per line. Open the intended milestone in both sessions.
4. As the developer, save a delivery note, refresh to confirm it persisted and submit revision 1. As the client, refresh, read the criteria beside the evidence and request changes with feedback of at least five characters.
5. Refresh as the developer, read the feedback, save another note and submit revision 2. As the client, refresh and compare revisions. Return to the current delivery and approve revision 2. A stale tab must reload before a new decision.
6. Open **Preview invoice** and check the approved revision, client, currency and amount. Refreshing the preview reads the same approval. It creates no payment and sends nothing.

Submission freezes the evidence records, criteria, names, amount and currency. External links remain references. PostgreSQL protects the snapshots and their decisions. Earlier approvals without a revision stay unverified and cannot unlock a preview. Only the project client can decide. Optional note summaries use an already available on-device model on request. If unavailable, review the original note manually. Remote delivery analysis and invoice dispatch are disabled.

Guest mode is a read-only sample. Use two registered accounts for a real delivery. Password reset email delivery is unavailable. GitHub sync, social sign-in and hosted AI require separate provider setup and are outside this local demo.

## Verify a release

Use a separate, disposable database named `devflow_test` on `127.0.0.1` or `localhost`. Export **both** `DATABASE_URL` and `TEST_DATABASE_URL` in your shell with the same local PostgreSQL URL ending in `/devflow_test` and no query string. Stop the dev servers. The browser test starts its own server on port 5179 and adds fresh accounts and delivery records on every run.

```sh
npm run db:generate
npm run db:migrate:deploy
npm run typecheck
npm test --prefix backend
npm run build --prefix backend
npm run build
npx playwright install chromium
node tests/e2e/financial.cjs
npm run test:delivery
npm run test:delivery -- --smoke
```

For installed Chrome, skip the Chromium install and set `BROWSER_CHANNEL=chrome` in the shell. The [browser test](tests/e2e/delivery.cjs) uses two isolated sessions, blocks off-site browser requests, and counts backend fetch attempts and Prisma payment writes. It simulates model availability and a failed load. Screenshots go to `output/playwright/`. The [CI workflow](.github/workflows/delivery.yml) uses a fresh PostgreSQL service.

The optional `--smoke` run repeats the journey and tests sign-in recovery, guest personas, role guards, navigation, route headings, keyboard focus and selected workspace actions. It also checks color tokens in both themes. A route check does not exercise every action on that page.

### Populated migration and recovery

In a separate empty database, run this SQL regression with the PostgreSQL 17 client tools. Set local `PGUSER` and `PGPORT` as needed. The script expects the database name below and a loopback connection.

```sh
createdb -h 127.0.0.1 devflow_legacy
psql -X -h 127.0.0.1 -d devflow_legacy -f tests/e2e/legacy.sql
```

The script applies the old schema, inserts synthetic evidence and an approval, rolls back the revision migration inside a transaction, reapplies it and checks that the old approval remains unbound. Use a fresh database for each run. The fixture executes SQL directly and has no Prisma migration history.

For a populated local database, stop writes and save a custom-format `pg_dump -Fc` backup before migration. If a committed migration must be undone, restore the backup with `pg_restore --exit-on-error` into a new empty database. Check counts, evidence and approval links with the previous app revision before switching its local connection. Preserve the migrated database for comparison. A restore only contains data through the backup time.

### Financial boundaries

The financial check creates its own synthetic ledger outside the browser journey. It exercises the real database with signature verification stubbed and outbound fetch blocked. An early refund and mismatched currency deliberately produce error logs. The script must exit successfully. Client spend deducts gross refunds. Net receipts also deduct verified fees after fee reversals. Outstanding invoices subtract captured gross. Mixed reports offer a currency selector without exchange-rate conversion.

Invoice creation stays disabled in both the HTTP controller and payment service. Provider settlement, payout execution, concurrent webhook ordering and production reconciliation remain unverified. Do not configure production services for these tests.

---

<details>
<summary>Historical project overview and buildathon notes</summary>

The original material below describes earlier plans and prototypes. Use the setup, release scope and verification steps above for the current workspace.

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0F172A,50:6366F1,100:06B6D4&height=250&section=header&text=DevFlow&fontSize=75&fontColor=ffffff&animation=fadeIn&fontAlignY=35&desc=From%20Code%20to%20Cash&descAlignY=58&descSize=25" width="100%"/>

# DevFlow — From Code to Cash

### Development Evidence. Intelligent Verification. Trusted Payments.

**An AI-powered milestone intelligence and payment orchestration platform connecting software development progress with evidence-based approvals and PayPal invoicing.**

<br/>

[![Domain](https://img.shields.io/badge/Domain-FinTech-6366F1?style=for-the-badge)](https://github.com/Tharunnagabramhagna/DevFlow)
[![AI](https://img.shields.io/badge/Powered_By-Artificial_Intelligence-8B5CF6?style=for-the-badge)](https://github.com/Tharunnagabramhagna/DevFlow)
[![PayPal](https://img.shields.io/badge/Payments-PayPal-003087?style=for-the-badge&logo=paypal&logoColor=white)](https://developer.paypal.com/)
[![GitHub](https://img.shields.io/badge/Integration-GitHub-181717?style=for-the-badge&logo=github)](https://github.com/)

[![Status](https://img.shields.io/badge/Status-In_Development-F59E0B?style=for-the-badge)](https://github.com/Tharunnagabramhagna/DevFlow)
[![License](https://img.shields.io/github/license/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=10B981)](./LICENSE)
[![Buildathon](https://img.shields.io/badge/Buildathon-1.0-06B6D4?style=for-the-badge)](https://github.com/Tharunnagabramhagna/DevFlow)

<br/>

[![Explore Application](https://img.shields.io/badge/Explore_Application-6366F1?style=for-the-badge&logo=vercel&logoColor=white)](https://dev-flow-4g7o.vercel.app/)
[![Documentation](https://img.shields.io/badge/Documentation-0F172A?style=for-the-badge&logo=readthedocs&logoColor=white)](./docs/)
[![Report Issue](https://img.shields.io/badge/Report_an_Issue-EF4444?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Tharunnagabramhagna/DevFlow/issues)

<br/>

[Overview](#overview) •
[Problem](#the-problem) •
[Solution](#our-solution) •
[Features](#core-capabilities) •
[Architecture](#system-architecture) •
[Getting Started](#getting-started) •
[Team](#meet-the-team)

</div>

---

## Overview

DevFlow is a milestone intelligence and payment orchestration platform designed to bridge the gap between software development activity, project verification, client approvals, and payment coordination.

Modern software collaborations generate substantial development evidence through commits, pull requests, issues, and repository activity. However, translating that evidence into meaningful milestone assessments remains a fragmented and largely manual process.

DevFlow introduces a unified workflow that brings together:

- Structured project agreements and milestones.
- GitHub-based development evidence.
- AI-assisted requirement and milestone analysis.
- Explainable verification reports.
- Human-controlled approval decisions.
- PayPal invoice orchestration.
- Payment-status synchronization through verified webhooks.

Our mission is to make development-to-payment workflows more transparent, accountable, and evidence-driven.

> Code demonstrates progress. Evidence builds confidence. Human approval establishes accountability.

---

## The Problem

Software development and payment workflows are often disconnected.

| Challenge | Consequence |
|---|---|
| Ambiguous project agreements | Unclear expectations and deliverables |
| Manual milestone verification | Time-consuming review processes |
| Fragmented development evidence | Difficulty understanding actual progress |
| Delayed client approvals | Increased communication overhead |
| Payment coordination difficulties | Delayed or uncertain invoicing |
| Limited transparency | Reduced confidence between stakeholders |
| Disconnected platforms | Repetitive administrative work |

Developers may complete significant work without a clear approval mechanism, while clients may struggle to determine whether agreed requirements have been fulfilled.

The underlying problem is not simply payment processing. It is the lack of a structured connection between development evidence, milestone decisions, and financial workflows.

---

## Our Solution

DevFlow introduces an evidence-driven coordination layer between software development and payment systems.

<div align="center">

### Agreement → Evidence → Intelligence → Approval → Invoice → Payment

</div>

```mermaid
flowchart LR
    A[Project Agreement] --> B[Structured Milestones]
    B --> C[GitHub Evidence]
    C --> D[AI Analysis]
    D --> E[Human Approval]
    E --> F[PayPal Invoice]
    F --> G[Payment Tracking]

    style A fill:#334155,color:#ffffff
    style B fill:#6366F1,color:#ffffff
    style C fill:#181717,color:#ffffff
    style D fill:#8B5CF6,color:#ffffff
    style E fill:#06B6D4,color:#ffffff
    style F fill:#003087,color:#ffffff
    style G fill:#10B981,color:#ffffff
```

Rather than treating repository activity as automatic proof of completed work, DevFlow aims to organize and evaluate evidence against agreed requirements.

Authorized humans retain control over milestone decisions, while PayPal handles payment processing.

---

## Why DevFlow?

| Traditional Workflow | DevFlow Approach |
|---|---|
| Unstructured agreements | Structured milestone definitions |
| Manual progress updates | Repository-backed development evidence |
| Repeated repository inspection | AI-assisted evidence analysis |
| Scattered communication | Centralized review workflow |
| Subjective progress assessments | Requirement-linked verification reports |
| Disconnected invoice creation | Approval-linked invoice orchestration |
| Manual payment-status tracking | Webhook-driven payment updates |
| Limited decision traceability | Structured approval and evidence records |

DevFlow is designed to complement existing development and payment platforms rather than replace them.

---

## Core Capabilities

The following capabilities describe DevFlow's product scope. Individual features may be at different stages of implementation and validation.

### 01 — Intelligent Agreement Analysis

Transform project agreements into structured, actionable milestone information.

- Requirement extraction.
- Milestone identification.
- Deliverable classification.
- Acceptance criteria extraction.
- Deadline and payment amount identification.
- Detection of ambiguous requirements.

### 02 — GitHub Evidence Integration

Connect software development activity with project milestones.

- Repository authorization and selection.
- Commit and pull request retrieval.
- Development activity synchronization.
- Changed-file analysis.
- Issue and repository metadata collection.
- Evidence-to-milestone association.

### 03 — AI-Powered Milestone Intelligence

Evaluate available development evidence against milestone requirements.

- Requirement coverage analysis.
- Context-aware evidence interpretation.
- Missing evidence identification.
- Potential inconsistency detection.
- Confidence and uncertainty indicators.
- Structured milestone recommendations.

### 04 — Explainable Verification Reports

Make AI-generated assessments easier to understand and review.

- Requirement-level assessments.
- Supporting evidence references.
- Identified gaps and limitations.
- Milestone progress summaries.
- Confidence indicators.
- Human-readable recommendations.

### 05 — Human-in-the-Loop Approval

Maintain human control over critical project decisions.

- Review verification reports.
- Inspect supporting development evidence.
- Request additional work.
- Approve or reject milestones.
- Record approval decisions.
- Preserve decision accountability.

### 06 — PayPal Invoice Orchestration

Connect authorized milestone decisions with invoice workflows.

- Approval-linked invoice generation.
- Milestone and invoice association.
- Invoice-status tracking.
- Payment history.
- Payment-state synchronization.

### 07 — Verified Payment Webhooks

Design reliable payment-event processing through PayPal.

- Webhook signature verification.
- Event validation.
- Duplicate-event protection.
- Idempotent processing.
- Invoice and payment-state updates.

### 08 — Unified Project Dashboard

Provide a centralized view of development and payment activity.

- Project overview.
- Milestone progress.
- Repository activity.
- AI-generated assessments.
- Pending approvals.
- Invoice information.
- Payment status.

---

## Product Design Principles

<div align="center">

| Evidence First | AI Assisted | Human Controlled | Payment Aware |
|:---:|:---:|:---:|:---:|
| Repository-backed context | Intelligent assessment | Authorized decisions | PayPal orchestration |
| Traceable information | Explainable outputs | Clear accountability | Verified status updates |

</div>

DevFlow is built around four fundamental principles:

**Evidence over assumptions.** Development activity should support milestone assessments.

**Intelligence over repetitive administration.** AI should reduce review overhead without replacing responsible decision-making.

**Human authority over autonomous financial decisions.** AI must never independently approve payments.

**Integration over reinvention.** Existing development and payment infrastructure should be leveraged responsibly.

---

## End-to-End Workflow

```mermaid
flowchart TD
    A[Client Creates Project] --> B[Upload Project Agreement]
    B --> C[AI Agreement Analysis]
    C --> D[Structured Milestones]
    D --> E[Connect GitHub Repository]
    E --> F[Collect Development Evidence]
    F --> G[AI Milestone Analysis]
    G --> H[Generate Verification Report]
    H --> I{Human Review}

    I -->|Changes Required| J[Request Additional Work]
    J --> F

    I -->|Approved| K[Create PayPal Invoice]
    K --> L[Client Completes Payment]
    L --> M[PayPal Webhook Event]
    M --> N[Validate Payment Event]
    N --> O[Update Payment Status]
    O --> P[Dashboard Updated]

    style A fill:#6366F1,color:#ffffff
    style C fill:#8B5CF6,color:#ffffff
    style G fill:#8B5CF6,color:#ffffff
    style I fill:#F59E0B,color:#ffffff
    style K fill:#003087,color:#ffffff
    style P fill:#10B981,color:#ffffff
```

The workflow represents the intended integrated product experience.

---

## AI Intelligence Architecture

DevFlow's planned AI architecture separates responsibilities into specialized processing stages.

```mermaid
flowchart TB
    A[Project Agreement] --> B[Agreement Analysis Agent]
    B --> C[Structured Requirements]

    D[GitHub Repository] --> E[Evidence and Context Agent]
    E --> F[Structured Evidence]

    C --> G[Milestone Verification Agent]
    F --> G

    G --> H[Report Generation Agent]
    H --> I[Explainable Verification Report]
    I --> J[Authorized Human Review]

    style B fill:#6366F1,color:#ffffff
    style E fill:#6366F1,color:#ffffff
    style G fill:#8B5CF6,color:#ffffff
    style H fill:#06B6D4,color:#ffffff
    style J fill:#10B981,color:#ffffff
```

### Specialized AI Responsibilities

| Agent | Responsibility |
|---|---|
| Agreement Analysis Agent | Extract requirements, milestones, and acceptance criteria |
| Evidence and Context Agent | Organize repository activity into relevant context |
| Milestone Verification Agent | Compare development evidence with agreed requirements |
| Report Generation Agent | Consolidate findings into explainable reports |

### AI Safety and Reliability

- AI-generated assessments are recommendations.
- Confidence indicators are not guarantees of correctness.
- Missing evidence does not necessarily imply incomplete work.
- Repository content must be treated as untrusted input.
- AI outputs should be supported by traceable evidence.
- Human approval must remain mandatory for financial workflows.

---

## Example Verification Report

The following example illustrates the intended report format.

```json
{
  "milestoneId": "milestone_001",
  "milestone": "Authentication Module",
  "status": "REVIEW_REQUIRED",
  "summary": "Authentication development has progressed.",
  "requirements": [
    {
      "requirement": "User registration",
      "status": "SUPPORTED_BY_EVIDENCE",
      "evidence": [
        "Pull request #12",
        "Commit abc123"
      ]
    },
    {
      "requirement": "Password reset",
      "status": "INSUFFICIENT_EVIDENCE",
      "evidence": []
    }
  ],
  "confidence": 0.82,
  "recommendation": "Review missing password reset evidence.",
  "humanApprovalRequired": true
}
```

This is illustrative sample data, not a measured accuracy result or a confirmed production API response.

---

## System Architecture

DevFlow follows a modular architecture designed to separate presentation, business logic, AI processing, persistence, and external integrations.

```mermaid
flowchart TB
    U[Client / Developer]

    subgraph Presentation["Presentation Layer"]
        FE[React + TypeScript]
        UI[Project Dashboard]
    end

    subgraph Application["Application Layer"]
        API[Node.js + Express]
        AUTH[Authentication and Authorization]
        MS[Project and Milestone Services]
        GS[GitHub Integration]
        PS[PayPal Integration]
    end

    subgraph Intelligence["AI Intelligence Layer"]
        AI[Python + FastAPI]
        AG[AI Agent Workflows]
        RP[Verification Reports]
    end

    subgraph Persistence["Data Layer"]
        ORM[Prisma ORM]
        DB[(PostgreSQL)]
    end

    subgraph External["External Services"]
        GH[GitHub API]
        PP[PayPal API]
        WH[PayPal Webhooks]
        LLM[LLM Provider]
    end

    U --> FE
    FE --> UI
    UI --> API

    API --> AUTH
    API --> MS
    API --> GS
    API --> PS
    API --> AI
    API --> ORM

    AI --> AG
    AG --> LLM
    AG --> RP

    GS --> GH
    PS --> PP
    WH --> API

    ORM --> DB

    style FE fill:#06B6D4,color:#ffffff
    style API fill:#6366F1,color:#ffffff
    style AI fill:#8B5CF6,color:#ffffff
    style DB fill:#336791,color:#ffffff
    style PP fill:#003087,color:#ffffff
    style GH fill:#181717,color:#ffffff
```

### Architectural Responsibilities

| Layer | Responsibility |
|---|---|
| Presentation | Dashboards, project management, and review interfaces |
| Application | Business logic, authorization, and service coordination |
| Intelligence | Agreement analysis, evidence evaluation, and reporting |
| Persistence | Structured project, milestone, invoice, and payment data |
| Integration | GitHub evidence retrieval and PayPal coordination |

This diagram describes the intended architecture and does not imply that every component is production-ready.

---

## Technology Stack

<div align="center">

### Frontend

![React](https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)

### Backend

![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express.js](https://img.shields.io/badge/Express.js-000000?style=for-the-badge&logo=express&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)

### AI & Intelligence

![Python](https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white)
![LLM](https://img.shields.io/badge/LLM-Intelligence-8B5CF6?style=for-the-badge)
![Agentic AI](https://img.shields.io/badge/Agentic_AI-Workflows-6366F1?style=for-the-badge)

### Database

![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-2D3748?style=for-the-badge&logo=prisma&logoColor=white)

### Integrations

![GitHub API](https://img.shields.io/badge/GitHub_API-181717?style=for-the-badge&logo=github&logoColor=white)
![PayPal](https://img.shields.io/badge/PayPal_API-003087?style=for-the-badge&logo=paypal&logoColor=white)
![OAuth](https://img.shields.io/badge/OAuth-Authorization-EB5424?style=for-the-badge)
![Webhooks](https://img.shields.io/badge/Webhooks-Event_Driven-06B6D4?style=for-the-badge)

### Infrastructure & Development

![Docker](https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)
![Git](https://img.shields.io/badge/Git-F05032?style=for-the-badge&logo=git&logoColor=white)
![GitHub](https://img.shields.io/badge/GitHub-181717?style=for-the-badge&logo=github&logoColor=white)
![VS Code](https://img.shields.io/badge/VS_Code-007ACC?style=for-the-badge&logo=visualstudiocode&logoColor=white)

</div>

The stack reflects the project's documented technical direction. Individual integrations require implementation and validation.

---

## Repository Structure

```text
DevFlow/
│
├── .github/                 # GitHub configuration
├── ai-service/              # AI intelligence service
├── backend/                 # Backend APIs and business logic
├── database/                # Database-related resources
├── docs/                    # Technical documentation
├── frontend/                # User-facing application
├── scripts/                 # Development and utility scripts
├── tests/                   # Testing resources
│
├── .env.example             # Environment configuration template
├── .gitignore               # Git exclusion rules
├── docker-compose.yml       # Container configuration
├── package.json             # Project configuration
├── package-lock.json        # Dependency lockfile
├── vercel.json              # Deployment configuration
├── LICENSE                  # MIT License
└── README.md                # Project documentation
```

The modular organization supports independent development, testing, and future expansion of major system components.

---

## Database Design

DevFlow's conceptual data model connects users, projects, milestones, development evidence, approval decisions, invoices, and payment events.

```mermaid
erDiagram
    USER ||--o{ PROJECTMEMBER : joins
    PROJECT ||--o{ PROJECTMEMBER : contains
    PROJECT ||--o{ AGREEMENT : defines
    PROJECT ||--o{ MILESTONE : includes
    PROJECT ||--o{ GITHUBREPOSITORY : connects
    MILESTONE ||--o{ EVIDENCE : supported_by
    MILESTONE ||--o{ VERIFICATIONREPORT : assessed_by
    MILESTONE ||--o{ APPROVAL : reviewed_through
    MILESTONE ||--o{ INVOICE : billed_through
    INVOICE ||--o{ PAYMENT : tracks
    PAYMENT ||--o{ WEBHOOKEVENT : updated_by
```

### Core Data Entities

| Entity | Purpose |
|---|---|
| User | Account and identity information |
| Project | Collaborative software development project |
| ProjectMember | Project membership and roles |
| Agreement | Project requirements and agreement metadata |
| Milestone | Deliverables, deadlines, and payment amounts |
| GitHubRepository | Connected repository information |
| Evidence | Development activity references |
| VerificationReport | AI-generated milestone assessments |
| Approval | Human review decisions |
| Invoice | PayPal invoice references |
| Payment | Payment records and status |
| WebhookEvent | Payment-event processing records |

The diagram represents the conceptual model. The actual database schema remains the authoritative implementation reference.

---

## API Architecture

DevFlow follows a REST-oriented approach for communication between application components.

| API Domain | Responsibility |
|---|---|
| Authentication | Account registration, login, and session management |
| Projects | Project creation and management |
| Milestones | Deliverable definitions and progress tracking |
| GitHub | Repository authorization and evidence retrieval |
| AI Verification | Agreement analysis and milestone assessment |
| Approvals | Human review and decision management |
| Payments | Invoice orchestration and payment tracking |
| Webhooks | External payment-event processing |

Refer to the backend implementation and documentation for the actual supported routes, request schemas, and authentication requirements.

[Explore Backend](./backend/) · [Technical Documentation](./docs/)

---

## Payment Orchestration

DevFlow is designed to connect approved milestones with PayPal invoice workflows.

```mermaid
stateDiagram-v2
    [*] --> PendingApproval
    PendingApproval --> ChangesRequested
    ChangesRequested --> PendingApproval
    PendingApproval --> Approved
    Approved --> InvoiceCreated
    InvoiceCreated --> AwaitingPayment
    AwaitingPayment --> PaymentConfirmed
    AwaitingPayment --> PaymentFailed
    PaymentFailed --> AwaitingPayment
    PaymentConfirmed --> Completed
    Completed --> [*]
```

### Payment Design Principles

- Invoice creation must follow authorized milestone approval.
- Payment processing is handled by PayPal.
- Webhook events must be validated before updating payment records.
- Duplicate events must not create duplicate financial records.
- Financial operations should be traceable and auditable.
- Payment states should reflect verified provider information.

> **Important:** DevFlow is not an escrow service, bank, or financial custodian. It does not directly hold customer funds. AI assessments do not independently authorize financial transactions.

---

## User Roles

| Role | Intended Responsibilities |
|---|---|
| Client | Define projects, review evidence, approve milestones, and complete payments |
| Developer | Connect repositories, implement deliverables, and provide development evidence |
| Authorized Reviewer | Review milestone assessments and record approval decisions |
| System Services | Coordinate evidence processing, AI analysis, and payment-status updates |

Role permissions must be enforced by backend authorization rather than relying exclusively on frontend controls.

---

## Security and Reliability

Security is a core architectural requirement, particularly because DevFlow interacts with development repositories and financial workflows.

| Security Area | Design Requirement |
|---|---|
| Authentication | Secure identity and session management |
| Authorization | Project-level and role-based access controls |
| GitHub Integration | Least-privilege repository access |
| Credential Management | Environment-based secret configuration |
| AI Input Handling | Treat repository content as untrusted |
| Human Approval | Mandatory authorization for milestone decisions |
| Payment Webhooks | Signature and event verification |
| Idempotency | Protection against duplicate financial operations |
| Data Validation | Validate incoming requests and external events |
| Auditability | Preserve important evidence and decision records |

### Responsible AI

DevFlow's AI components are intended to assist decision-making, not replace it.

The system should communicate uncertainty, preserve evidence references, and avoid treating generated assessments as definitive proof of contractual completion.

These are design requirements and development objectives, not a claim of completed security certification or independent audit.

---

## Getting Started

### Prerequisites

Before configuring the project locally, ensure that the relevant development tools are available:

- Git.
- Node.js and npm.
- Python.
- PostgreSQL.
- Docker and Docker Compose, where applicable.
- GitHub integration credentials.
- PayPal sandbox credentials.
- Supported AI provider credentials.

### 1. Clone the Repository

```bash
git clone https://github.com/Tharunnagabramhagna/DevFlow.git
cd DevFlow
```

### 2. Review Project Configuration

Inspect the root configuration and service-specific documentation before installing dependencies.

```bash
npm run
```

This displays the npm scripts available in the root package configuration.

### 3. Configure Environment Variables

Create a local environment file using the supplied template.

For Linux, macOS, or Git Bash:

```bash
cp .env.example .env
```

For Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Populate the environment variables required by the services you intend to run.

### 4. Install Dependencies

Follow the dependency requirements defined in the root project and individual service directories.

### 5. Configure the Database

Review the database resources and Prisma configuration before applying database migrations.

### 6. Configure External Integrations

Use appropriate development credentials for GitHub, the configured AI provider, and PayPal.

Server-side environment files are loaded in priority order by `backend/src/config/env.ts`: `backend/.env` first, then root `.env` (using placeholders from `.env.example`; never commit real credentials). Restart the backend (`npm run dev`) after editing `.env` values.

- **GitHub OAuth (Account Connection)**:
  - Required server environment variables (placed in `backend/.env` or root `.env`; never exposed to regular users): `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and optional `GITHUB_CALLBACK_URL`.
  - Exact verified OAuth callback URL (`backend/src/modules/auth/auth.routes.ts` & `backend/src/modules/auth/auth.service.ts`): `http://localhost:3000/api/auth/github/callback` (default `${CLIENT_URL}/api/auth/github/callback` routed through Vite's `/api` proxy in `frontend/vite.config.ts` to backend port `3001`, or set `GITHUB_CALLBACK_URL` explicitly if targeting another origin).
  - Account connection (`Connect GitHub`) requests identity-only scopes (`read:user user:email`), stores no broad `repo` OAuth token, and stays independent from project linking and GitHub App installations.
- **PayPal Sandbox (Admin-verified preview only; invoice dispatch remains disabled)**:
  - Create a Sandbox REST app in the [PayPal Developer Sandbox Dashboard](https://developer.paypal.com/dashboard/applications/sandbox).
  - Set placeholders on the server: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_BASE_URL=https://api-m.sandbox.paypal.com`, and optional `PAYPAL_WEBHOOK_ID`.
  - Signed-in admins can run **Test Sandbox connection** inside **Integrations → PayPal** (`POST /api/payments/paypal/test-sandbox`), which only checks Sandbox OAuth credentials and refuses live PayPal URLs.
- **Google Gemini Cloud Chat**:
  - Set `AI_PROVIDER=gemini`, `GEMINI_API_KEY`, and `AI_MODEL` (default `gemini-3.5-flash`).
  - Shared Gemini is off by default. Both `AI_STARTER_ALLOWANCE_PER_USER` (one-time per account) and `AI_GLOBAL_STARTER_CAP` (database-wide) must be positive. Either zero disables shared requests and skips the counter table. Apply [migration 14](docs/LOCAL_MIGRATION_14.md) before enabling both. Missing or inaccessible counters block shared requests.
  - Counters persist across restarts and key changes. There is no scheduled reset. Each shared chat turn and each structured Gemini attempt (including retries) reserves both slots atomically. Definite chat provider rejections and pre-send cancellations release it. Timeouts, cancellations after sending and uncertain delivery still count. Personal turns require explicit session key selection and consume no starter capacity.
  - When shared access is disabled, unavailable or exhausted, signed-in users can supply a session-only personal Gemini key in **Integrations** or **AI Chat** (held only in server memory; Google may apply usage charges to their key).

### 7. Start the Application

Use the scripts defined in the current package configuration and service documentation to launch the required components.

### Configuration References

| Resource | Location |
|---|---|
| Environment template | [.env.example](./.env.example) |
| Package configuration | [package.json](./package.json) |
| Container configuration | [docker-compose.yml](./docker-compose.yml) |
| Deployment configuration | [vercel.json](./vercel.json) |
| Technical documentation | [docs/](./docs/) |

Exact service commands and environment requirements may evolve as development progresses.

Never commit real credentials, access tokens, API keys, or payment secrets to the repository.

---

## Testing Strategy

DevFlow's testing strategy aims to validate individual components and integrated workflows.

```mermaid
flowchart BT
    A[Unit Tests] --> B[Integration Tests]
    B --> C[API Validation]
    C --> D[End-to-End Testing]
    D --> E[Security and Payment Validation]

    style A fill:#334155,color:#ffffff
    style B fill:#6366F1,color:#ffffff
    style C fill:#8B5CF6,color:#ffffff
    style D fill:#06B6D4,color:#ffffff
    style E fill:#10B981,color:#ffffff
```

| Testing Category | Focus |
|---|---|
| Unit Testing | Individual functions and business logic |
| Integration Testing | Communication between services |
| API Testing | Request validation and authorization |
| AI Evaluation | Evidence relevance and assessment quality |
| Payment Testing | PayPal sandbox workflows |
| Webhook Testing | Signature validation and duplicate events |
| End-to-End Testing | Complete project-to-payment workflow |
| Security Testing | Access control and credential protection |

Testing resources are maintained in the [tests directory](./tests/).

---

## Development Status

<div align="center">

![Development](https://img.shields.io/badge/Development-Active-6366F1?style=for-the-badge)
![Architecture](https://img.shields.io/badge/Architecture-Modular-06B6D4?style=for-the-badge)
![Release](https://img.shields.io/badge/Release-Pre_Production-F59E0B?style=for-the-badge)

</div>

DevFlow is an actively evolving project.

The repository contains the foundational application structure, frontend and backend resources, AI service directory, database resources, documentation, testing resources, and deployment configuration.

The presence of a component in the repository does not necessarily indicate complete integration or production readiness.

### Development Roadmap

#### Phase 1 — Project Foundation

- [x] Establish project repository.
- [x] Define product vision and architecture.
- [x] Establish modular repository organization.
- [x] Add environment configuration template.
- [x] Add container and deployment configuration.
- [x] Establish project documentation.

#### Phase 2 — Core Application

- [ ] Complete and validate authentication workflows.
- [ ] Validate project and milestone management.
- [ ] Finalize role-based access control.
- [ ] Validate database persistence.
- [ ] Complete integrated dashboard workflows.

#### Phase 3 — AI Intelligence

- [ ] Validate agreement extraction.
- [ ] Complete evidence-to-requirement mapping.
- [ ] Evaluate milestone assessment quality.
- [ ] Improve explainable verification reports.
- [ ] Validate human review workflows.

#### Phase 4 — Payment Integration

- [ ] Validate approval-linked invoice generation.
- [ ] Complete PayPal sandbox workflow testing.
- [ ] Validate webhook signature verification.
- [ ] Test duplicate-event protection.
- [ ] Validate payment-state synchronization.

#### Phase 5 — Production Readiness

- [ ] Comprehensive end-to-end testing.
- [ ] Security assessment.
- [ ] Performance optimization.
- [ ] Monitoring and observability.
- [ ] Deployment hardening.
- [ ] Production integration validation.

Unchecked items represent completion or validation milestones, not necessarily features that have never been started.

---

## Innovation and Differentiation

DevFlow's differentiation lies in connecting multiple stages of software collaboration into a unified, evidence-driven workflow.

```mermaid
flowchart TD
    A[DevFlow Innovation] --> B[Development Evidence]
    A --> C[AI Intelligence]
    A --> D[Human Governance]
    A --> E[Payment Orchestration]

    B --> F[Transparent Progress]
    C --> G[Explainable Assessments]
    D --> H[Accountable Decisions]
    E --> I[Coordinated Payments]

    F --> J[Trusted Collaboration]
    G --> J
    H --> J
    I --> J

    style A fill:#6366F1,color:#ffffff
    style C fill:#8B5CF6,color:#ffffff
    style D fill:#06B6D4,color:#ffffff
    style E fill:#003087,color:#ffffff
    style J fill:#10B981,color:#ffffff
```

### Key Differentiators

- Development evidence connected to milestone requirements.
- AI-assisted analysis with explainable recommendations.
- Human-controlled financial authorization.
- Approval-linked PayPal invoicing.
- Modular architecture supporting future integrations.
- Centralized development-to-payment visibility.

DevFlow is not simply a project management tool, an AI chatbot, or a payment dashboard. Its proposed value comes from connecting these capabilities within a coordinated workflow.

---

## Target Users and Use Cases

| Target User | Potential Application |
|---|---|
| Freelance Developers | Document milestone progress and coordinate invoicing |
| Startup Teams | Improve visibility into outsourced development |
| Software Agencies | Manage client-facing deliverables and approvals |
| Independent Clients | Review development evidence before milestone approval |
| Distributed Teams | Centralize development and review information |
| Contract-Based Projects | Associate agreed deliverables with payment workflows |

---

## Expected Impact

DevFlow aims to deliver value across three dimensions.

### For Developers

- Clearer milestone expectations.
- Better visibility into completed work.
- Reduced repetitive progress reporting.
- More organized approval and invoicing workflows.

### For Clients

- Easier access to relevant development evidence.
- Improved understanding of milestone progress.
- Structured review and approval mechanisms.
- Better visibility into invoice and payment status.

### For Organizations

- More traceable collaboration processes.
- Reduced administrative fragmentation.
- Improved project oversight.
- A foundation for scalable development coordination.

These are intended benefits. Quantitative impact measurements require real-world evaluation.

---

## Future Enhancements

| Enhancement | Potential Value |
|---|---|
| Advanced Evidence Intelligence | Deeper contextual analysis of development activity |
| CI/CD Integration | Incorporate build and test evidence |
| Multi-Repository Projects | Support larger development ecosystems |
| Advanced Analytics | Visualize milestone and project performance |
| Notification System | Improve communication around approvals and invoices |
| Additional Platform Integrations | Expand beyond GitHub |
| Explainability Improvements | Strengthen evidence-linked AI reporting |
| Organization Workspaces | Support larger teams and agencies |
| Audit History | Improve decision and event traceability |
| Advanced Agreement Intelligence | Handle more complex project requirements |

---

## Repository Analytics

<div align="center">

![Repository Size](https://img.shields.io/github/repo-size/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=6366F1)
![Last Commit](https://img.shields.io/github/last-commit/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=10B981)
![Top Language](https://img.shields.io/github/languages/top/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=3178C6)

![Stars](https://img.shields.io/github/stars/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=F59E0B)
![Forks](https://img.shields.io/github/forks/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=8B5CF6)
![Contributors](https://img.shields.io/github/contributors/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=06B6D4)

![Open Issues](https://img.shields.io/github/issues/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=6366F1)
![Pull Requests](https://img.shields.io/github/issues-pr/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=06B6D4)
![Commit Activity](https://img.shields.io/github/commit-activity/m/Tharunnagabramhagna/DevFlow?style=for-the-badge&color=10B981)

<br/>

[View Commit History](https://github.com/Tharunnagabramhagna/DevFlow/commits/main/) •
[View Contributors](https://github.com/Tharunnagabramhagna/DevFlow/graphs/contributors) •
[View Insights](https://github.com/Tharunnagabramhagna/DevFlow/pulse)

</div>

Repository metrics are generated dynamically through GitHub and Shields.io.

---

## Buildathon 1.0

<div align="center">

![Hackathon](https://img.shields.io/badge/Buildathon-1.0-6366F1?style=for-the-badge)
![FinTech](https://img.shields.io/badge/Track-FinTech-06B6D4?style=for-the-badge)
![AI](https://img.shields.io/badge/Innovation-Artificial_Intelligence-8B5CF6?style=for-the-badge)
![Productivity](https://img.shields.io/badge/Focus-Developer_Productivity-10B981?style=for-the-badge)

</div>

DevFlow brings together artificial intelligence, financial technology, and developer productivity to address a practical software collaboration challenge.

The project emphasizes:

- Real-world problem relevance.
- Technical feasibility.
- Responsible AI integration.
- Evidence-driven decision support.
- Human-controlled payment workflows.
- Modular and extensible architecture.
- Long-term product potential.

---

## Meet the Team

<div align="center">

### The Minds Behind DevFlow

| Team Member | Project |
|:---:|:---:|
| Satrasala Tharun | DevFlow |
| Sowjanya | DevFlow |
| Surya | DevFlow |
| Ram Nallam | DevFlow |

<br/>

<a href="https://github.com/Tharunnagabramhagna/DevFlow/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Tharunnagabramhagna/DevFlow" alt="DevFlow GitHub Contributors"/>
</a>

**United by innovation. Driven by engineering. Focused on impact.**

</div>

---

## Contributing

Contributions, technical feedback, bug reports, and improvement suggestions are welcome.

### Contribution Workflow

1. Fork the repository.
2. Create a dedicated feature branch.
3. Implement and test your changes.
4. Commit changes with a meaningful message.
5. Push your branch.
6. Open a pull request for review.

```bash
git checkout -b feature/your-feature
git add .
git commit -m "feat: add your feature"
git push origin feature/your-feature
```

### Contribution Guidelines

- Maintain existing architectural conventions.
- Write clean and understandable code.
- Validate changes before submission.
- Document significant architectural modifications.
- Avoid committing credentials or sensitive information.
- Preserve authorization and payment security boundaries.
- Clearly explain the purpose of each pull request.

---

## License

This project is distributed under the **MIT License**.

See the [LICENSE](./LICENSE) file for complete licensing information.

External platforms, APIs, trademarks, and services remain subject to their respective terms and policies.

---

## Acknowledgements

DevFlow builds upon the capabilities of established technologies and developer ecosystems.

- GitHub — Development collaboration and repository infrastructure.
- PayPal — Payment processing and invoicing infrastructure.
- React and TypeScript — Modern application development.
- Node.js and Express — Backend application services.
- Python and FastAPI — AI service development.
- PostgreSQL and Prisma — Structured data management.
- Docker and Vercel — Development and deployment infrastructure.
- The open-source community — Tools, libraries, and engineering knowledge.

---

## Disclaimer

DevFlow is currently an actively developed software project.

It is not a licensed financial institution, escrow provider, or payment custodian.

AI-generated reports are intended to support human decisions and should not be treated as definitive proof of contractual completion.

Production use involving financial transactions requires appropriate security validation, integration testing, compliance review, and adherence to applicable platform policies.

---

<div align="center">

# From Code to Cash.

### Building a more transparent connection between software development and payments.

**Evidence-Driven. AI-Assisted. Human-Controlled.**

<br/>

[![Explore DevFlow](https://img.shields.io/badge/Explore_DevFlow-6366F1?style=for-the-badge&logo=vercel&logoColor=white)](https://dev-flow-4g7o.vercel.app/)
[![GitHub](https://img.shields.io/badge/View_on_GitHub-181717?style=for-the-badge&logo=github)](https://github.com/Tharunnagabramhagna/DevFlow)
[![Star Repository](https://img.shields.io/badge/Star_This_Repository-F59E0B?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Tharunnagabramhagna/DevFlow)

<br/>

![Visitors](https://visitor-badge.laobi.icu/badge?page_id=Tharunnagabramhagna.DevFlow)

**Designed and developed by Team DevFlow**

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:0F172A,50:6366F1,100:06B6D4&height=130&section=footer" width="100%"/>

</div>

</details>
