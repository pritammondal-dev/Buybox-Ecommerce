# Buybox E-Commerce — Multi-Vendor Marketplace

Buybox is a full-stack multi-vendor e-commerce marketplace built with **Next.js, React, Node.js, Express, and MongoDB**. It brings customers, independent vendors, and marketplace operations teams into one platform, with separate experiences for the customer storefront, vendor console, and administrator/superadmin console.

The platform is designed around vendor-scoped catalog and fulfillment operations, marketplace-level order coordination, inventory management, payment processing, refunds, commissions, and vendor settlements.

> **Project status:** This README describes the repository's implemented application structure and documented capabilities. Individual integrations and production readiness depend on valid environment configuration, provider credentials, deployment infrastructure, and current verification. Do not treat a local test result as proof of production readiness.

---

## Contents

- [Platform at a glance](#platform-at-a-glance)
- [Architecture](#architecture)
- [Features](#features)
  - [Customer storefront](#1-customer-storefront)
  - [Vendor console](#2-vendor-console)
  - [Administrator and superadmin](#3-administrator-and-superadmin)
  - [Multi-vendor order lifecycle](#4-multi-vendor-order-lifecycle)
  - [Marketplace finance](#5-marketplace-finance)
  - [Analytics and operational automation](#6-analytics-and-operational-automation)
- [Technology stack](#technology-stack)
- [Integrations and services](#integrations-and-services)
- [Security](#security)
- [Repository structure](#repository-structure)
- [Local development](#local-development)
- [Testing and verification](#testing-and-verification)
- [Documentation](#documentation)
- [Configuration and deployment notes](#configuration-and-deployment-notes)
- [License](#license)

---

## Platform at a glance

| Area | Purpose |
|---|---|
| Customer storefront | Product discovery, shopping, checkout, account, order tracking, returns, and support |
| Vendor console | Vendor onboarding, catalog, inventory, order fulfillment, returns, finance, and support |
| Administrator console | Marketplace operations, catalog governance, vendor/customer management, orders, finance, content, and support |
| Superadmin controls | High-privilege platform governance, access administration, financial approvals, and audit oversight |
| Backend API | Authentication, authorization, marketplace domain logic, integrations, and data access |
| Background processing | Queue-backed jobs and operational workflows using Redis/BullMQ where configured |

## Architecture

The application uses a Next.js frontend and an Express API backed by MongoDB. The frontend contains separate route areas for customers, vendors, and administrators. Backend routes, controllers, services, models, repositories, middleware, and validators separate HTTP handling from domain logic.

```mermaid
flowchart TB
    subgraph UI["Frontend — Next.js App Router / React"]
      Store["Customer Storefront"]
      Vendor["Vendor Console"]
      Admin["Administrator / Superadmin"]
    end

    subgraph API["Backend — Node.js / Express"]
      Auth["Authentication and RBAC"]
      Routes["API Routes and Controllers"]
      Services["Domain Services"]
      Jobs["Background Jobs / Workers"]
    end

    DB[("MongoDB / Mongoose")]
    Redis[("Redis / BullMQ")]
    Providers["External Providers"]
    Media["Local or S3-Compatible Media Storage"]

    Store --> Auth
    Vendor --> Auth
    Admin --> Auth
    Auth --> Routes --> Services
    Services --> DB
    Jobs <--> Redis
    Jobs --> Services
    Services <--> Providers
    Services --> Media
```

External providers are used only when their corresponding adapters, credentials, and environment configuration are enabled.

---

## Features

### 1. Customer storefront

- Responsive storefront and product discovery.
- Product listing, category and collection browsing, search, filtering, and sorting.
- Product detail pages with product variants, pricing, media, and available product information.
- Shopping cart, wishlist, product comparison, and coupon/discount flows.
- Checkout and payment-provider integration.
- Customer account, profile, saved addresses, and account/security settings.
- Order history, order details, shipment tracking, and invoice-related views.
- Cancellation, return/RMA, refund-status, and customer-support workflows.
- Promotional content such as banners, campaigns, offers, and events where configured.
- Product reviews, ratings, questions, and answers.

### 2. Vendor console

- Vendor onboarding and compliance/KYC workflow.
- Vendor dashboard and business analytics.
- Product creation, editing, variant/SKU management, catalog status, and bulk import/export.
- Inventory visibility and stock management.
- Warehouse information, stock adjustments, transfers, and inventory operations.
- Vendor-scoped order review and fulfillment actions.
- Shipment processing, tracking, and delivery-status visibility.
- Return/RMA review and vendor-side inspection or response workflows.
- Product reviews and customer questions.
- Finance views for wallet, commissions, settlements, withdrawals, bank accounts, and statements.
- Notifications, support tickets, settings, and activity/security history.

### 3. Administrator and superadmin

Marketplace administration is organized around operational domains, with access governed by roles and permissions.

- **Dashboard and analytics:** marketplace performance and operational summaries.
- **Catalog governance:** products, categories, brands, attributes, collections, reviews, and import/export.
- **Vendor and customer management:** onboarding, KYC/compliance, account administration, and support.
- **Order operations:** order visibility, vendor allocations, shipments, cancellations, returns, and refunds.
- **Inventory operations:** warehouses, stock adjustments, transfers, reconciliation, and low-stock visibility.
- **Finance:** payment records, commissions, vendor balances, settlements, withdrawals, bank details, statements, and reconciliation.
- **Marketing and content:** banners, campaigns, coupons, promotions, pages, media, and other storefront content.
- **Support and communications:** tickets, complaints, notifications, and customer/vendor communication workflows.
- **Platform governance:** administrator accounts, job roles, permission matrices, audit/activity logs, sessions, and system settings.
- **Superadmin-only controls:** privileged administration and approval workflows protected by stronger authorization boundaries.

The exact menu items and actions available to an operator depend on the assigned role and permission configuration.

### 4. Multi-vendor order lifecycle

A customer can place one checkout containing products supplied by different vendors. The marketplace backend coordinates the resulting vendor-specific work so that each vendor handles only the items allocated to that vendor.

The intended operational model is:

1. Customer adds products from one or more vendors to the cart and checks out.
2. The backend records the customer purchase and allocates relevant line items into vendor-scoped order/fulfillment records.
3. Each vendor sees and processes its own allocated items.
4. Each vendor can manage its own fulfillment and shipment progress independently.
5. A cancellation, return, or fulfillment issue for one vendor's allocation should not automatically alter another vendor's independent allocation.
6. The customer-facing account provides visibility into the resulting order and shipment information.
7. Financial attribution and settlement calculations are tracked against the relevant vendor and marketplace rules.

Actual behavior is governed by the current backend implementation, order state transitions, and payment/refund policies. Validate the complete workflow in the target environment before enabling live transactions.

### 5. Marketplace finance

The repository contains finance and payment domain functionality for marketplace operations, including:

- Payment-provider order/payment verification and webhook handling.
- Refund application, review, approval, and disbursement workflows.
- Vendor commission and settlement calculations.
- Vendor wallet and withdrawal workflows.
- Finance statements and transaction visibility.
- Reconciliation and duplicate-operation safeguards.
- Auditability around sensitive financial operations.

Payment capture, refunds, and settlement disbursement must be tested with provider sandbox credentials before production use. Never commit live API keys or webhook secrets.

### 6. Analytics and operational automation

The project includes operational reporting and automation-oriented services. Examples include:

- Sales, product, customer, and inventory analytics.
- Inventory turnover, stock aging, low-stock monitoring, and reorder signals.
- Campaign and promotional scheduling where configured.
- Queue-backed notifications and asynchronous processing.
- Cart/order recovery and payment/order reconciliation workflows where enabled.
- Catalog and operational consistency checks.

These capabilities should be described as **analytics and workflow automation**. A dedicated AI/ML recommendation or generative-AI feature is not claimed by this README.

---

## Technology stack

Versions below reflect the project manifests inspected for this documentation; check the package manifests for the exact versions on your branch.

| Layer | Technologies |
|---|---|
| Frontend framework | Next.js 16, React 19 |
| Styling | Tailwind CSS 4 |
| State management | Zustand |
| Forms and validation | React Hook Form, Zod |
| HTTP/API client | Axios |
| UI and motion | Lucide React, Motion, Sonner |
| Backend runtime | Node.js |
| Backend framework | Express 5 |
| Database and ODM | MongoDB, Mongoose 9 |
| Authentication and security | JWT, bcrypt, Google auth library, Helmet, CORS, express-rate-limit, cookie-parser |
| Background jobs | Redis, BullMQ, ioredis |
| Payments | Razorpay SDK; PayPal provider adapter |
| Shipping | Shiprocket, Delhivery, and configurable shipping adapters |
| Email | Nodemailer/SMTP and Elastic Email client |
| File and data utilities | Multer, XLSX, adm-zip, UUID/nanoid |
| Logging | Pino |
| Testing and quality | Jest, Supertest, React Testing Library, ESLint, Prettier |

---

## Integrations and services

Provider support is adapter/configuration based. Availability in a deployment depends on the corresponding credentials, environment variables, network access, and provider account setup.

| Service area | Repository integration |
|---|---|
| Payments | Razorpay integration and PayPal provider adapter |
| Shipping | Shiprocket, Delhivery, and custom shipping adapters |
| Email | SMTP/Nodemailer and Elastic Email |
| Media storage | Local storage and S3-compatible storage support |
| Background processing | Redis and BullMQ workers/queues |
| Product data | Spreadsheet import/export and ZIP-based image staging |

---

## Security

Security-related implementation areas include:

- JWT-based authentication and session/token handling.
- Role-based and permission-based authorization for customer, vendor, administrator, and superadmin operations.
- Password hashing with bcrypt.
- Request validation and centralized middleware.
- Security headers with Helmet and controlled CORS configuration.
- Rate limiting and trusted-proxy-aware request handling.
- Audit/activity logging for sensitive operational actions.
- Separation of vendor-scoped data and privileged administrative operations.
- Safeguards around payment, refund, and settlement workflows.

Security controls must be reviewed against the actual deployment topology. Configure secrets through the hosting environment or a secrets manager; do not place production credentials in source control.

---

## Repository structure

The following is a high-level guide. Some folders and filenames may differ between branches.

```text
Buybox-Ecommerce/
├── backend/
│   ├── src/
│   │   ├── config/          # Database and provider configuration
│   │   ├── constants/       # Domain constants and permissions
│   │   ├── controllers/     # HTTP controllers
│   │   ├── middlewares/     # Authentication, authorization, validation
│   │   ├── models/          # Mongoose models
│   │   ├── repositories/    # Data access
│   │   ├── routes/          # API route definitions
│   │   ├── services/        # Domain and integration services
│   │   └── validators/      # Request validation
│   ├── tests/               # Backend tests
│   ├── storage/             # Local media storage (if configured)
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── app/             # Next.js App Router
│   │   │   ├── (storefront)/# Customer-facing routes
│   │   │   ├── vendor/      # Vendor console
│   │   │   └── administrator/ # Admin and superadmin routes
│   │   ├── components/      # Reusable UI
│   │   ├── constants/       # Frontend constants and permissions
│   │   ├── hooks/           # Custom React hooks
│   │   ├── lib/             # Shared utilities
│   │   ├── services/        # API service wrappers
│   │   └── stores/          # Zustand stores
│   ├── tests/
│   └── package.json
├── docs/                    # Project documentation, if present on branch
└── package.json             # Root scripts and configuration
```

---

## Local development

### Prerequisites

- Git
- Node.js version supported by the package manifests (Node.js 20+ is recommended)
- MongoDB local instance or MongoDB Atlas database
- Redis, if running queue-backed features locally
- Provider sandbox credentials for payment, shipping, email, or object storage features you want to exercise

### 1. Clone the repository

```bash
git clone https://github.com/pritammondal-dev/Buybox-Ecommerce.git
cd Buybox-Ecommerce
```

### 2. Install dependencies

Use the root scripts and package manager conventions defined in the checked-in package manifests. If installing each application separately:

```bash
cd backend
npm install

cd ../frontend
npm install
```

### 3. Configure environment variables

Create local environment files based on the actual environment examples and configuration readers in the repository. Do not assume that the illustrative names below cover every feature or match every branch.

Backend configuration commonly includes:

```ini
NODE_ENV=development
PORT=5000
MONGODB_URI=mongodb://127.0.0.1:27017/buybox
JWT_SECRET=replace_with_a_long_random_secret
REFRESH_TOKEN_SECRET=replace_with_a_different_long_random_secret
CLIENT_URL=http://localhost:3000
```

Frontend configuration commonly includes:

```ini
NEXT_PUBLIC_API_URL=http://localhost:5000/api/v1
NEXT_PUBLIC_SOCKET_URL=http://localhost:5000
```

Payment, email, OAuth, shipping, Redis, and object-storage settings are provider- and feature-specific. Inspect the backend/frontend configuration code and any checked-in `.env.example` files for the complete required variable names. Keep real secrets out of Git.

### 4. Start the applications

Run the scripts defined by the relevant `package.json` files. A common local development arrangement is:

Backend:

```bash
cd backend
npm run dev
```

Frontend (in a second terminal):

```bash
cd frontend
npm run dev
```

The default local URLs used by the project documentation are:

- Frontend: http://localhost:3000
- Backend: http://localhost:5000

Confirm the configured ports and API base URL for your checked-out branch before starting the applications.

---

## Testing and verification

Run tests using the scripts declared in the current package manifests. Typical commands include:

```bash
# Backend test suite
npm --prefix backend test

# Frontend test suite
npm --prefix frontend test -- --watchAll=false

# Frontend production build
npm --prefix frontend run build
```

Use the project-specific test scripts for targeted suites. Before merging or releasing, verify at minimum:

- Customer registration, login, browsing, cart, checkout, and order history.
- Vendor isolation, catalog updates, stock changes, order acceptance, and fulfillment.
- Multi-vendor checkout with independent vendor fulfillment and shipment updates.
- Cancellation, returns, refund authorization, and refund execution.
- Payment webhooks, duplicate-event handling, and reconciliation.
- Role/permission enforcement and direct API access restrictions.
- Responsive storefront and dashboard behavior.
- Production build, environment configuration, logs, and background workers.

Test reports are point-in-time evidence. Re-run the relevant suites against the exact commit and environment being released.

---

## Documentation

Consult the repository's `docs/` directory when it exists on your branch. It may contain architecture, API, database, security, operations, and historical project documentation. Treat current source code and current operational runbooks as authoritative when documentation and implementation differ.

---

## Configuration and deployment notes

- Use separate development, staging, and production credentials.
- Configure payment and shipping webhooks with the exact deployed callback URLs.
- Configure Google OAuth authorized origins and redirect URIs in the provider console.
- Use HTTPS and secure cookie settings in production.
- Configure MongoDB backups, indexes, access restrictions, and transaction support as required by the application.
- Provision Redis for queue-backed features and monitor worker health.
- Configure persistent media storage and backups; local filesystem storage may not be suitable for ephemeral hosting.
- Set trusted proxy configuration and rate limits to match the actual infrastructure.
- Verify email deliverability, domain authentication, and provider limits.
- Run security, integration, and end-to-end tests before accepting real customer payments.

---

## License

This project is proprietary software developed for Buybox E-Commerce. All rights reserved.
