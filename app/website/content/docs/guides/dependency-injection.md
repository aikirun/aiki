---
title: Dependency Injection
description: Share database connections, API clients and services across every execution.
---

Inject dependencies that are created once at startup and shared by every execution — database connections, API clients, services — into tasks and workflows with higher-order functions. For values created fresh per execution, like trace IDs, use [Context](./context.md) instead.

## Higher-Order Functions (Startup Dependencies)

Use this pattern for dependencies like database connections, API clients, or services that should be created once at startup and reused across all executions.

### Tasks

Wrap your task definition in a function that accepts dependencies:

```typescript
import { task } from "@aikirun/workflow";

interface EmailService {
	send(to: string, subject: string, body: string): Promise<void>;
}

const createNotifyCustomer = (emailService: EmailService) =>
	task({
		name: "notify-customer",
		async handler(input: { email: string; message: string }) {
			await emailService.send(input.email, "Order Update", input.message);
		},
	});

// At startup, inject your real service:
const emailService = new SendGridEmailService(process.env.SENDGRID_API_KEY);
export const notifyCustomer = createNotifyCustomer(emailService);
```

### Workflows

The same pattern works for workflows. This one takes the email service and creates the task above with it:

```typescript
import { workflow } from "@aikirun/workflow";

const orderWorkflow = workflow({ name: "order-processing" });

const createOrderWorkflowV1 = (emailService: EmailService) => {
	const notifyCustomer = createNotifyCustomer(emailService);

	return orderWorkflow.v("1.0.0", {
		async handler(run, input: { orderId: string; email: string }) {
			// Process order...

			await notifyCustomer.start(run, {
				email: input.email,
				message: `Order ${input.orderId} is on its way`,
			});
		},
	});
};

// At startup:
export const orderWorkflowV1 = createOrderWorkflowV1(emailService);
```

## When to Use Which

| Pattern | Use Case | Lifetime |
|---------|----------|----------|
| **Higher-order functions** | Database connections, API clients, services | Created once at startup |
| **[Context](./context.md)** | Trace IDs, request metadata, user context | Created per execution |

**Higher-order functions** are best for:
- Dependencies that are expensive to create (DB connections, HTTP clients)
- Stateful services that should be shared
- External service clients with connection pooling

**Context** is best for:
- Per-request tracing and observability
- User-specific context that varies per execution
- Lightweight metadata that doesn't need connection management

## Next Steps

- **[Context](./context.md)** - Per-execution context for workflow runs
- **[Tasks](../core-concepts/tasks.md)** - Task definition and execution
- **[Workflows](../core-concepts/workflows/index.md)** - Workflow orchestration
- **[Retry Strategies](./retry-strategies.md)** - Configure automatic retries
