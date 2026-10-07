import { Injectable } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import { requestContext } from "../context/request-context";

/**
 * Rate limits signed-in traffic per user and anonymous traffic per IP. Runs after AuthGuard, so
 * many users sharing one address (office NAT, mobile carriers) do not exhaust each other's budget.
 */
@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const userId = requestContext.get()?.auth?.userId;
    return userId ? `user:${userId}` : `ip:${String(req.ip ?? "unknown")}`;
  }
}
