import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: { rpc },
}));

import {
  checkRegularBookingWindow,
  getActiveBookingSlotsForDate,
  getAvailableRegularBookingWindowIds,
} from "@/services/booking-availability";

describe("Booking availability tests", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it("returns active booking slots when the request succeeds", async () => {
    const slots = [{ id: "1", start_time: "09:00", end_time: "10:00" }];

    rpc.mockResolvedValue({ data: slots, error: null });

    const result = await getActiveBookingSlotsForDate("2026-12-15");

    expect(result).toEqual({ success: true, slots });
  });

  it("handles a missing database function", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "42883", message: "Function missing" },
    });

    const result = await getActiveBookingSlotsForDate("2026-12-15");

    expect(result.success).toBe(false);
  });

  it("returns available booking window IDs", async () => {
    rpc.mockResolvedValue({
      data: ["morning"],
      error: null,
    });

    const windows = [{ id: "morning", startTime: "09:00", endTime: "10:00" }];

    const result = await getAvailableRegularBookingWindowIds(
      "2026-12-15",
      windows,
      0,
    );

    expect(result).toEqual(new Set(["morning"]));
  });

  it("allows a booking when the requested window is available", async () => {
    rpc.mockResolvedValue({
      data: ["requested"],
      error: null,
    });

    const result = await checkRegularBookingWindow(
      "2026-12-15",
      "09:00",
      "10:00",
      0,
    );

    expect(result.success).toBe(true);
  });

  it("rejects a booking when the requested window is unavailable", async () => {
    rpc.mockResolvedValue({
      data: ["other-window"],
      error: null,
    });

    const result = await checkRegularBookingWindow(
      "2026-12-15",
      "09:00",
      "10:00",
      0,
    );

    expect(result.success).toBe(false);
  });

  it("returns an empty set when no booking windows are available", async () => {
    const result = await getAvailableRegularBookingWindowIds(
      "2026-12-15",
      [],
      0,
    );

    expect(result).toEqual(new Set());
    expect(rpc).not.toHaveBeenCalled();
  });
});
