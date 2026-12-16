import { event, task, workflow } from "@aikirun/workflow";

// #region task
const activateTrial = task({
  name: "activate-trial",
  async handler(userId: string) {
    console.log(`Activated 14-day trial for ${userId}`);
  },
});
// #endregion task

const downgradeToFree = task({
  name: "downgrade-to-free",
  async handler(userId: string) {
    console.log(`Downgraded ${userId} to the free plan`);
  },
});

const sendReceipt = task({
  name: "send-receipt",
  async handler(userId: string) {
    console.log(`Sent a receipt to ${userId}`);
  },
});

// #region workflow
export const trialV1 = workflow({ name: "subscription-trial" }).v("1.0.0", {
  events: { paymentReceived: event() },

  async handler(run, input: { userId: string }) {
    await activateTrial.start(run, input.userId);

    // #region wait
    // Wait until payment is received or the 14-day trial expires
    const result = await run.events.paymentReceived.wait({
      timeout: { days: 14 },
    });

    if (result.timeout) {
      await downgradeToFree.start(run, input.userId);
      return;
    }
    await sendReceipt.start(run, input.userId);
    // #endregion wait
  },
});
// #endregion workflow
