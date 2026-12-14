import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: { rpc, from },
}));

import {
  checkRegularBookingWindow,
  getActiveBookingSlotsForDate,
  getAvailableRegularBookingWindowIds,
} from "@/services/booking-availability";

describe("Booking availability tests", () => {
  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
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

it('passes the selected service to the service-aware availability endpoint', async () => {
  const window = { id: 'morning', startTime: '09:00', endTime: '10:00' };
  rpc.mockResolvedValue({ data: ['morning'], error: null });
  await expect(getAvailableRegularBookingWindowIds('2026-12-15', [window], 10, undefined, 'service-id'))
    .resolves.toEqual(new Set(['morning']));
  expect(rpc).toHaveBeenCalledWith('get_service_regular_booking_availability', {
    p_booking_date: '2026-12-15', p_buffer_minutes: 10, p_excluded_booking_id: null, p_service_id: 'service-id',
    p_windows: [{ id: 'morning', start_time: '09:00', end_time: '10:00' }],
  });
});

describe('Regular photographer capacity across database versions', () => {
  const serviceId = '11111111-1111-4111-8111-111111111111';
  const date = '2026-12-15';
  const windows = [{ id: 'morning', startTime: '09:00:00', endTime: '09:30:00' }];
  const missingRpc = { code: 'PGRST202', message: 'Missing service availability function' };
  const missingPosition = { code: '42703', message: 'column photographers.regular_position does not exist' };
  const read = () => getAvailableRegularBookingWindowIds(date, windows, 30, undefined, serviceId);

  function mockSchema(error: typeof missingPosition | null) {
    const limit = vi.fn().mockResolvedValue({ data: null, error });
    const select = vi.fn().mockReturnValue({ limit });
    from.mockReturnValue({ select });
    return { select, limit };
  }

  beforeEach(() => {
    rpc.mockReset();
    from.mockReset();
  });

  it('uses the deployed capacity function only for the pre-settings schema', async () => {
    rpc.mockResolvedValueOnce({ error: missingRpc }).mockResolvedValueOnce({ data: ['morning'] });
    const { select, limit } = mockSchema(missingPosition);
    await expect(read()).resolves.toEqual(new Set(['morning']));
    const args = {
      p_booking_date: date, p_buffer_minutes: 30, p_excluded_booking_id: null,
      p_windows: [{ id: 'morning', start_time: '09:00:00', end_time: '09:30:00' }],
    };
    expect(rpc.mock.calls).toEqual([
      ['get_service_regular_booking_availability', { ...args, p_service_id: serviceId }],
      ['get_regular_booking_availability', args],
    ]);
    expect(from).toHaveBeenCalledWith('photographers');
    expect(select).toHaveBeenCalledWith('regular_position');
    expect(limit).toHaveBeenCalledWith(0);
  });

  it('rechecks the requested time and preserves reschedule exclusions on the older schema', async () => {
    rpc.mockResolvedValueOnce({ error: missingRpc }).mockResolvedValueOnce({ data: [] });
    mockSchema(missingPosition);
    const result = await checkRegularBookingWindow(date, '09:00', '09:30', 30, 'original', serviceId);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/No regular photographer/);
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_excluded_booking_id: 'original', p_buffer_minutes: 30 });
  });

  it('accepts an empty eligible list as final even when the general roster could be free', async () => {
    rpc.mockResolvedValueOnce({ data: [] });
    await expect(read()).resolves.toEqual(new Set());
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(from).not.toHaveBeenCalled();
  });

  it.each([null, { code: '42501', message: 'Forbidden' }, { code: '42703', message: 'Other column' }])(
    'fails closed if service settings may exist (schema result %j)', async (error) => {
      rpc.mockResolvedValueOnce({ error: missingRpc });
      mockSchema(error);
      await expect(read()).rejects.toEqual(error ?? missingRpc);
      expect(rpc).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['42501', 'PGRST301', '57014', '42883', '22P02'])(
    'never retries an access, timeout, SQL or input failure on a broader roster (%s)', async (code) => {
      rpc.mockResolvedValueOnce({ error: { code } });
      await expect(read()).rejects.toMatchObject({ code });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(from).not.toHaveBeenCalled();
    },
  );

  it('keeps the legacy RPC failure distinct from a full schedule', async () => {
    rpc.mockResolvedValueOnce({ error: missingRpc }).mockResolvedValueOnce({ error: { code: '42501' } });
    mockSchema(missingPosition);
    const result = await checkRegularBookingWindow(date, '09:00', '09:30', 30, undefined, serviceId);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/could not check photographer availability/);
  });

  it.each([null, 'morning', [123]])('rejects malformed slot results (%j)', async (data) => {
    rpc.mockResolvedValueOnce({ data });
    await expect(read()).rejects.toThrow(/invalid availability response/);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
