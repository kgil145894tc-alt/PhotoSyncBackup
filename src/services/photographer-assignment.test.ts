import { beforeEach, describe, expect, it, vi } from "vitest";

const { supabaseState } = vi.hoisted(() => ({
  supabaseState: { current: null as any },
}));

vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return supabaseState.current;
  },
}));

import {
  addPhotographer,
  assignPhotographer,
  getBookingPhotographerNames,
  getPhotographerErrorCode,
  getPhotographerOptions,
  getPhotographerRoster,
} from "@/services/photographer-assignment";

describe("Photographer assignment service tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    supabaseState.current = {
      rpc: vi.fn(),
      from: vi.fn(),
    };
  });

  it("rejects getting photographer options when Supabase is unavailable", async () => {
    supabaseState.current = null;

    await expect(getPhotographerOptions("booking-1")).rejects.toThrow(
      "Supabase is unavailable.",
    );
  });

  it("gets photographer options for a booking", async () => {
    const options = [
      {
        id: "photographer-1",
        display_name: "Owner",
        available: true,
        assigned: false,
      },
    ];

    supabaseState.current.rpc.mockResolvedValue({
      data: options,
      error: null,
    });

    await expect(getPhotographerOptions("booking-1")).resolves.toEqual(options);

    expect(supabaseState.current.rpc).toHaveBeenCalledWith(
      "get_booking_photographer_options",
      { p_booking_id: "booking-1" },
    );
  });

  it("returns an empty list when no photographer options are returned", async () => {
    supabaseState.current.rpc.mockResolvedValue({
      data: null,
      error: null,
    });

    await expect(getPhotographerOptions("booking-1")).resolves.toEqual([]);
  });

  it("throws when getting photographer options fails", async () => {
    const error = new Error("Could not load photographers.");

    supabaseState.current.rpc.mockResolvedValue({
      data: null,
      error,
    });

    await expect(getPhotographerOptions("booking-1")).rejects.toBe(error);
  });

  it("rejects assigning a photographer when Supabase is unavailable", async () => {
    supabaseState.current = null;

    await expect(
      assignPhotographer("booking-1", "photographer-1"),
    ).rejects.toThrow("Supabase is unavailable.");
  });

  it("assigns a photographer to a booking", async () => {
    supabaseState.current.rpc.mockResolvedValue({
      error: null,
    });

    await expect(
      assignPhotographer("booking-1", "photographer-1"),
    ).resolves.toBeUndefined();

    expect(supabaseState.current.rpc).toHaveBeenCalledWith(
      "assign_booking_photographer",
      {
        p_booking_id: "booking-1",
        p_photographer_id: "photographer-1",
      },
    );
  });

  it("throws when photographer assignment fails", async () => {
    const error = new Error("Photographer is unavailable.");

    supabaseState.current.rpc.mockResolvedValue({ error });

    await expect(
      assignPhotographer("booking-1", "photographer-1"),
    ).rejects.toBe(error);
  });

  it("loads the roster and preserves position data when the column exists", async () => {
    const rows = [{ id: "photographer-1", display_name: "Owner", is_active: true, regular_position: null }];
    const order = vi.fn().mockResolvedValue({ data: rows, error: null });
    const select = vi.fn().mockReturnValue({ order });
    supabaseState.current.from.mockReturnValue({ select });

    await expect(getPhotographerRoster()).resolves.toEqual(rows);
    expect(select).toHaveBeenCalledExactlyOnceWith("id, display_name, is_active, regular_position");
  });

  it("loads real roster records without position data when the column is missing", async () => {
    const rows = [{ id: "photographer-1", display_name: "Owner", is_active: true }];
    const order = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { code: "42703", message: "column photographers.regular_position does not exist" } })
      .mockResolvedValueOnce({ data: rows, error: null });
    const select = vi.fn().mockReturnValue({ order });
    supabaseState.current.from.mockReturnValue({ select });

    await expect(getPhotographerRoster()).resolves.toEqual(rows);
    expect(select).toHaveBeenNthCalledWith(2, "id, display_name, is_active");
    expect(order).toHaveBeenNthCalledWith(2, "display_name");
  });

  it("preserves authorization errors when loading the roster", async () => {
    const error = { code: "42501", message: "permission denied for table photographers" };
    const order = vi.fn().mockResolvedValue({ data: null, error });
    const select = vi.fn().mockReturnValue({ order });
    supabaseState.current.from.mockReturnValue({ select });

    await expect(getPhotographerRoster()).rejects.toBe(error);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("rejects adding a photographer when Supabase is unavailable", async () => {
    supabaseState.current = null;

    await expect(addPhotographer("Owner")).rejects.toThrow(
      "Supabase is unavailable.",
    );
  });

  it("adds a photographer after trimming the name", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });

    supabaseState.current.from.mockReturnValue({ insert });

    await expect(addPhotographer("  Owner  ")).resolves.toBeUndefined();

    expect(supabaseState.current.from).toHaveBeenCalledWith("photographers");
    expect(insert).toHaveBeenCalledWith({
      display_name: "Owner",
    });
  });

  it("throws when adding a photographer fails", async () => {
    const error = new Error("Could not add photographer.");
    const insert = vi.fn().mockResolvedValue({ error });

    supabaseState.current.from.mockReturnValue({ insert });

    await expect(addPhotographer("Owner")).rejects.toBe(error);
  });

  it("rejects getting booking photographer names when Supabase is unavailable", async () => {
    supabaseState.current = null;

    await expect(
      getBookingPhotographerNames(["booking-1"], new AbortController().signal),
    ).rejects.toThrow("Supabase is unavailable.");
  });

  it("returns photographer names for bookings", async () => {
    const abortSignal = new AbortController().signal;

    const query = {
      select: vi.fn(),
      in: vi.fn(),
      abortSignal: vi.fn(),
    };

    query.select.mockReturnValue(query);
    query.in.mockReturnValue(query);
    query.abortSignal.mockResolvedValue({
      data: [
        {
          booking_id: "booking-1",
          photographer_name: "Owner",
        },
        {
          booking_id: "booking-2",
          photographer_name: "Owner's Brother",
        },
      ],
      error: null,
    });

    supabaseState.current.from.mockReturnValue(query);

    const result = await getBookingPhotographerNames(
      ["booking-1", "booking-2"],
      abortSignal,
    );

    expect(result).toEqual({
      "booking-1": "Owner",
      "booking-2": "Owner's Brother",
    });

    expect(supabaseState.current.from).toHaveBeenCalledWith(
      "booking_photographer_assignments",
    );
    expect(query.in).toHaveBeenCalledWith("booking_id", [
      "booking-1",
      "booking-2",
    ]);
    expect(query.abortSignal).toHaveBeenCalledWith(abortSignal);
  });

  it("returns an empty object when no booking IDs are provided", async () => {
    const result = await getBookingPhotographerNames(
      [],
      new AbortController().signal,
    );

    expect(result).toEqual({});
    expect(supabaseState.current.from).not.toHaveBeenCalled();
  });

  it("throws when loading booking photographer names fails", async () => {
    const error = new Error("Could not load assignments.");

    const query = {
      select: vi.fn(),
      in: vi.fn(),
      abortSignal: vi.fn(),
    };

    query.select.mockReturnValue(query);
    query.in.mockReturnValue(query);
    query.abortSignal.mockResolvedValue({
      data: null,
      error,
    });

    supabaseState.current.from.mockReturnValue(query);

    await expect(
      getBookingPhotographerNames(["booking-1"], new AbortController().signal),
    ).rejects.toBe(error);
  });

  it("splits photographer name requests into batches of 50", async () => {
    const bookingIds = Array.from(
      { length: 105 },
      (_, index) => `booking-${index + 1}`,
    );

    const requestedBatches: string[][] = [];

    const query = {
      select: vi.fn(),
      in: vi.fn((column: string, ids: string[]) => {
        requestedBatches.push(ids);
        return query;
      }),
      abortSignal: vi.fn().mockResolvedValue({
        data: [],
        error: null,
      }),
    };

    query.select.mockReturnValue(query);
    supabaseState.current.from.mockReturnValue(query);

    await getBookingPhotographerNames(bookingIds, new AbortController().signal);

    expect(requestedBatches.map((batch) => batch.length)).toEqual([50, 50, 5]);
  });

  it("returns the error code when an error contains one", () => {
    expect(getPhotographerErrorCode({ code: "23505" })).toBe("23505");
  });

  it("returns undefined when an error has no code", () => {
    expect(
      getPhotographerErrorCode(new Error("Unknown error")),
    ).toBeUndefined();
  });

  it("returns undefined when the error is null", () => {
    expect(getPhotographerErrorCode(null)).toBeUndefined();
  });
});
