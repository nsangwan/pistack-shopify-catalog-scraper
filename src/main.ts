import { Actor, log } from "apify";
import { createHttpClient } from "./http.js";
import { PRODUCT_EVENT, runActor, START_EVENT } from "./run.js";
import type { ActorInput } from "./types.js";

await Actor.main(async () => {
    const input = await Actor.getInput<ActorInput>();
    if (!input) throw new Error("Provide Actor input with at least one store");

    const http = createHttpClient();
    const charging = Actor.getChargingManager();
    try {
        const summary = await runActor(input, {
            get: http.get,
            isPayPerEvent: charging.getPricingInfo().isPayPerEvent,
            startCapacity: charging.calculateMaxEventChargeCountWithinLimit(START_EVENT),
            chargeStart: () => Actor.charge({ eventName: START_EVENT, count: 1 }),
            pushProducts: (batch) => Actor.pushData(batch, PRODUCT_EVENT),
            writeSummary: (summary) => Actor.setValue("SUMMARY", summary),
        });
        log.info("Catalog run finished", { products: summary.totalProducts, reason: summary.stopReason });
    } finally {
        await http.close();
    }
});
