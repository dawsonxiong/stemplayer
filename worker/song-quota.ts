import { DurableObject } from "cloudflare:workers";
import { SEPARATIONS_PER_HOUR } from "../app/lib/constants";

const limits = { ticket: 2 * SEPARATIONS_PER_HOUR, split: SEPARATIONS_PER_HOUR, warm: 20 };
type Action = keyof typeof limits;
type Counts = Record<Action, number> & { hour: number };

/** One object per client. Concurrent requests must see each other's reservations. */
export class SongQuota extends DurableObject {
  async take(action: Action): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const hour = Math.floor(Date.now() / 3_600_000);
      let counts = await this.ctx.storage.get<Counts>("counts");
      if (counts?.hour !== hour) {
        counts = { hour, ticket: 0, split: 0, warm: 0 };
        await this.ctx.storage.setAlarm((hour + 2) * 3_600_000);
      }
      if (counts[action] >= limits[action]) return false;
      counts[action]++;
      await this.ctx.storage.put("counts", counts);
      return true;
    });
  }

  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const counts = await this.ctx.storage.get<Counts>("counts");
      if (counts && counts.hour < Math.floor(Date.now() / 3_600_000))
        await this.ctx.storage.deleteAll();
    });
  }
}
