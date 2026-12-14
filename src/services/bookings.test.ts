import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  supabaseState,
  getBookingDraft,
  getBookablePackage,
  setSelectedPackage,
} = vi.hoisted(() => ({
  supabaseState: { current: null as any },
  getBookingDraft: vi.fn(),
  getBookablePackage: vi.fn(),
  setSelectedPackage: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return supabaseState.current;
  },
}));

vi.mock("@/services/booking-draft", () => ({
  getBookingDraft,
  setSelectedPackage,
}));

vi.mock("@/services/service-catalog", () => ({
  getBookablePackage,
}));

const {
  checkRegularBookingWindow,
  getActiveBookingSlotsForDate,
  createBookingStatusHistory,
  createAdminBookingSubmittedNotifications,
  emitBookingsChanged,
  emitCatalogChanged,
  getDefaultWorkingHoursWindow,
} = vi.hoisted(() => ({
  checkRegularBookingWindow: vi.fn(),
  getActiveBookingSlotsForDate: vi.fn(),
  createBookingStatusHistory: vi.fn(),
  createAdminBookingSubmittedNotifications: vi.fn(),
  emitBookingsChanged: vi.fn(),
  emitCatalogChanged: vi.fn(),
  getDefaultWorkingHoursWindow: vi.fn(),
}));

vi.mock("@/services/booking-availability", () => ({
  checkRegularBookingWindow,
  getActiveBookingSlotsForDate,
  regularBookingUnavailableMessage:
    "That date and time is not available for regular photography.",
}));

vi.mock("@/services/booking-status-history", () => ({
  createBookingStatusHistory,
}));

vi.mock("@/services/notifications", () => ({
  createAdminBookingSubmittedNotifications,
}));

vi.mock("@/services/booking-events", () => ({
  emitBookingsChanged,
}));

vi.mock("@/services/catalog-events", () => ({
  emitCatalogChanged,
}));

vi.mock("@/services/studio-settings", () => ({
  getDefaultWorkingHoursWindow,
}));

import { submitBookingRequest } from "@/services/bookings";

const validPackage = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  serviceId: "550e8400-e29b-41d4-a716-446655440001",
  name: "Portrait Package",
  priceAmount: 1000,
  price: "₱1,000",
  durationMinutes: 60,
  bufferMinutes: 0,
  minimumNoticeDays: 1,
  serviceCategory: "regular",
};

const validInformation = {
  fullName: "Test Client",
  email: "client@example.com",
  phone: "09123456789",
  notes: "",
};

function setupValidBookingSubmission(options?: {
  packageOverrides?: Record<string, unknown>;
  scheduleOverrides?: Record<string, unknown>;
  informationOverrides?: Record<string, unknown>;
  unavailableSlots?: unknown[];
  availableWindows?: unknown[];
  profileError?: { message: string } | null;
  bookingData?: { id: string } | null;
  bookingError?: { code?: string; message: string } | null;
}) {
  const selectedPackage = {
    ...validPackage,
    ...options?.packageOverrides,
  };

  const schedule = {
    bookingDate: "2099-12-15",
    startTime: "09:00",
    endTime: "10:00",
    ...options?.scheduleOverrides,
  };

  const information = {
    ...validInformation,
    ...options?.informationOverrides,
  };

  supabaseState.current.auth.getUser.mockResolvedValue({
    data: {
      user: {
        id: "550e8400-e29b-41d4-a716-446655440002",
      },
    },
    error: null,
  });

  getBookingDraft.mockReturnValue({
    package: selectedPackage,
    schedule,
    information,
  });

  getBookablePackage.mockResolvedValue({
    ...selectedPackage,
  });

  getDefaultWorkingHoursWindow.mockResolvedValue({
    startTime: "08:00",
    endTime: "17:00",
  });

  checkRegularBookingWindow.mockResolvedValue({
    success: true,
  });

  getActiveBookingSlotsForDate.mockResolvedValue({
    success: true,
    slots: [],
  });

  createBookingStatusHistory.mockResolvedValue(undefined);
  createAdminBookingSubmittedNotifications.mockResolvedValue(undefined);

  const unavailableSlots = options?.unavailableSlots ?? [];
  const availableWindows = options?.availableWindows ?? [
    {
      start_time: "08:00",
      end_time: "17:00",
    },
  ];

  supabaseState.current.from.mockImplementation((table: string) => {
    if (table === "time_slots") {
      let requestedStatus = "";

      const builder: any = {
        select: vi.fn().mockReturnThis(),

        eq: vi.fn((column: string, value: string) => {
          if (column === "status") {
            requestedStatus = value;
          }

          return builder;
        }),

        limit: vi.fn().mockImplementation(async () => ({
          data:
            requestedStatus === "unavailable"
              ? unavailableSlots
              : availableWindows,
          error: null,
        })),
      };

      return builder;
    }

    if (table === "profiles") {
      return {
        upsert: vi.fn().mockResolvedValue({
          error: options?.profileError ?? null,
        }),
      };
    }

    if (table === "bookings") {
      const builder: any = {
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),

        single: vi.fn().mockResolvedValue({
          data:
            options?.bookingData === undefined
              ? { id: "booking-test-001" }
              : options.bookingData,
          error: options?.bookingError ?? null,
        }),
      };

      return builder;
    }

    throw new Error(`Unexpected Supabase table: ${table}`);
  });
}

describe("Booking submission tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Provide a connected Supabase mock by default.
    supabaseState.current = {
      auth: {
        getUser: vi.fn(),
      },
      from: vi.fn(),
    };

    getBookingDraft.mockReturnValue({});
  });

  it("rejects a booking when Supabase is not connected", async () => {
    supabaseState.current = null;

    const result = await submitBookingRequest();

    expect(result).toEqual({
      message: "Supabase is not connected yet.",
      success: false,
    });
  });

  it("rejects a booking when no package is selected", async () => {
    getBookingDraft.mockReturnValue({
      package: undefined,
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Please choose a package before confirming your booking.",
    );
  });

  it("rejects a booking when no schedule is selected", async () => {
    getBookingDraft.mockReturnValue({
      package: { id: "sample-package" },
      schedule: undefined,
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Please choose an available date and time before confirming your booking.",
    );
  });

  it("rejects a booking when client information is missing", async () => {
    getBookingDraft.mockReturnValue({
      package: { id: "sample-package" },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: undefined,
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Please enter your name, email, and phone number before confirming your booking.",
    );
  });

  it("rejects a booking when the client's full name is empty", async () => {
    getBookingDraft.mockReturnValue({
      package: { id: "sample-package" },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "   ",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe("Please enter your full name.");
  });

  it("rejects a booking when the email address is invalid", async () => {
    getBookingDraft.mockReturnValue({
      package: { id: "sample-package" },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "invalid-email",
        phone: "09123456789",
        notes: "",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe("Please enter a valid email address.");
  });

  it("rejects a booking when the phone number is invalid", async () => {
    getBookingDraft.mockReturnValue({
      package: { id: "sample-package" },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "123",
        notes: "",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe("Please enter a valid phone number.");
  });

  it("blocks an invalid package ID before checking or saving a regular slot", async () => {
    setupValidBookingSubmission({ packageOverrides: { id: "invalid" } });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/choose a package/);
    expect(getBookablePackage).not.toHaveBeenCalled();
    expect(checkRegularBookingWindow).not.toHaveBeenCalled();
  });

  it("rejects a booking when the package uses sample IDs", async () => {
    getBookingDraft.mockReturnValue({
      package: {
        id: "sample-package",
        serviceId: "sample-service",
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Please choose a package from Services before submitting your booking.",
    );
  });

  it("rejects a booking when the client is not logged in", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Please log in again before submitting your booking request.",
    );
  });

  it("rejects a booking when the selected package is no longer available", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: { id: "550e8400-e29b-41d4-a716-446655440002" },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockResolvedValue(null);

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "This package or service is no longer available. Please choose another package.",
    );
  });

  it("handles an error when package verification fails", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: { id: "550e8400-e29b-41d4-a716-446655440002" },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockRejectedValue(new Error("Connection failed"));

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "We could not verify the selected package. Please check your connection and try again.",
    );
  });

  it("rejects a booking when the package price has changed", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: { id: "550e8400-e29b-41d4-a716-446655440002" },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
        price: "₱1,000",
        durationMinutes: 60,
        bufferMinutes: 0,
        minimumNoticeDays: 1,
        serviceCategory: "regular",
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440000",
      serviceId: "550e8400-e29b-41d4-a716-446655440001",
      name: "Portrait Package",
      priceAmount: 1200,
      price: "₱1,200",
      durationMinutes: 60,
      bufferMinutes: 0,
      minimumNoticeDays: 1,
      serviceCategory: "regular",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "The package price changed to ₱1,200. Please review the updated price and confirm again.",
    );

    expect(setSelectedPackage).toHaveBeenCalled();
  });

  it("rejects a booking when the selected time slot is too short", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: { id: "550e8400-e29b-41d4-a716-446655440002" },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
        price: "₱1,000",
        durationMinutes: 60,
        bufferMinutes: 0,
        minimumNoticeDays: 1,
        serviceCategory: "regular",
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440000",
      serviceId: "550e8400-e29b-41d4-a716-446655440001",
      name: "Portrait Package",
      priceAmount: 1000,
      price: "₱1,000",
      durationMinutes: 90,
      bufferMinutes: 0,
      minimumNoticeDays: 1,
      serviceCategory: "regular",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "This time slot is too short for the selected service. Please choose a slot that can fit 1 hr 30 min.",
    );
  });

  it("rejects a regular photography booking that exceeds two hours", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: { id: "550e8400-e29b-41d4-a716-446655440002" },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
        price: "₱1,000",
        durationMinutes: 150,
        bufferMinutes: 0,
        minimumNoticeDays: 1,
        serviceCategory: "regular",
      },
      schedule: {
        bookingDate: "2026-12-15",
        startTime: "09:00",
        endTime: "11:30",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440000",
      serviceId: "550e8400-e29b-41d4-a716-446655440001",
      name: "Portrait Package",
      priceAmount: 1000,
      price: "₱1,000",
      durationMinutes: 150,
      bufferMinutes: 0,
      minimumNoticeDays: 1,
      serviceCategory: "regular",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "A regular photography booking cannot exceed two hours.",
    );
  });
  it("rejects a booking that does not meet the minimum advance-booking notice", async () => {
    supabaseState.current.auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: "550e8400-e29b-41d4-a716-446655440002",
        },
      },
      error: null,
    });

    getBookingDraft.mockReturnValue({
      package: {
        id: "550e8400-e29b-41d4-a716-446655440000",
        serviceId: "550e8400-e29b-41d4-a716-446655440001",
        name: "Portrait Package",
        priceAmount: 1000,
        price: "₱1,000",
        durationMinutes: 60,
        bufferMinutes: 0,
        minimumNoticeDays: 1,
        serviceCategory: "regular",
      },
      schedule: {
        bookingDate: "2026-12-12",
        startTime: "09:00",
        endTime: "10:00",
      },
      information: {
        fullName: "Test Client",
        email: "client@example.com",
        phone: "09123456789",
        notes: "",
      },
    });

    getBookablePackage.mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440000",
      serviceId: "550e8400-e29b-41d4-a716-446655440001",
      name: "Portrait Package",
      priceAmount: 1000,
      price: "₱1,000",
      durationMinutes: 60,
      bufferMinutes: 0,
      minimumNoticeDays: 3,
      serviceCategory: "regular",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "This service requires booking at least 3 days in advance.",
    );
  });
  it("rejects a booking outside the studio's working hours", async () => {
    setupValidBookingSubmission({
      scheduleOverrides: {
        startTime: "20:00",
        endTime: "21:00",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "That time is outside the admin available time. Please choose another available slot.",
    );
  });

  it("rejects a booking when studio working hours cannot be verified", async () => {
    setupValidBookingSubmission({
      availableWindows: [],
    });

    getDefaultWorkingHoursWindow.mockRejectedValue(
      new Error("Could not load studio settings"),
    );

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "Studio working hours could not be verified. Please try again.",
    );
  });

  it("rejects a regular booking when the regular booking window is unavailable", async () => {
    setupValidBookingSubmission();

    checkRegularBookingWindow.mockResolvedValue({
      success: false,
      message: "That regular booking window is unavailable.",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe("That regular booking window is unavailable.");
  });

  it("rejects a large event when existing bookings cannot be checked", async () => {
    setupValidBookingSubmission({
      packageOverrides: {
        serviceCategory: "large_event",
      },
    });

    getActiveBookingSlotsForDate.mockResolvedValue({
      success: false,
      message: "Calendar query failed.",
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "We could not check if the selected time is still available: Calendar query failed.",
    );
  });

  it("rejects a large event that overlaps an existing booking", async () => {
    setupValidBookingSubmission({
      packageOverrides: {
        serviceCategory: "large_event",
      },
    });

    getActiveBookingSlotsForDate.mockResolvedValue({
      success: true,
      slots: [
        {
          start_time: "09:30",
          end_time: "10:30",
        },
      ],
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "That date and time overlaps with an existing booking or its preparation time. Please choose another available slot.",
    );
  });

  it("rejects a booking that overlaps an unavailable admin time slot", async () => {
    setupValidBookingSubmission({
      unavailableSlots: [
        {
          start_time: "09:30",
          end_time: "10:30",
        },
      ],
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "That date and time is no longer available. Please choose another available slot.",
    );
  });

  it("rejects a booking when saving client information fails", async () => {
    setupValidBookingSubmission({
      profileError: {
        message: "Profile save failed.",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "We could not save your contact details: Profile save failed.",
    );
  });

  it("handles a booking time conflict during insertion", async () => {
    setupValidBookingSubmission({
      bookingError: {
        code: "23505",
        message: "Duplicate booking.",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "That date and time was just taken. Please go back and choose another available slot.",
    );
  });

  it("handles the old one-active-booking database rule", async () => {
    setupValidBookingSubmission({
      bookingError: {
        code: "23505",
        message: "one_active_booking_per_client",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toContain(
      "The database is still using the old one-active-booking rule.",
    );
    expect(result.message).toContain(
      "docs/supabase-allow-multiple-active-bookings.sql",
    );
  });

  it("handles a regular booking exclusion conflict", async () => {
    setupValidBookingSubmission({
      bookingError: {
        code: "23P01",
        message: "Booking exclusion conflict.",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "That date and time is not available for regular photography.",
    );
  });

  it("handles other booking insertion errors", async () => {
    setupValidBookingSubmission({
      bookingError: {
        code: "500",
        message: "Database unavailable.",
      },
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      "We could not submit your booking: Database unavailable.",
    );
  });

  it("successfully submits a booking and creates its history and notification", async () => {
    setupValidBookingSubmission();

    const result = await submitBookingRequest();

    expect(result).toEqual({
      success: true,
    });

    expect(createBookingStatusHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-test-001",
        changedBy: "550e8400-e29b-41d4-a716-446655440002",
        status: "pending",
      }),
    );

    expect(createAdminBookingSubmittedNotifications).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-test-001",
        clientName: "Test Client",
        packageName: "Portrait Package",
      }),
    );

    expect(emitBookingsChanged).toHaveBeenCalled();
  });

  it("does not create booking history when the inserted booking has no ID", async () => {
    setupValidBookingSubmission({
      bookingData: null,
    });

    const result = await submitBookingRequest();

    expect(result.success).toBe(true);
    expect(createBookingStatusHistory).not.toHaveBeenCalled();
    expect(createAdminBookingSubmittedNotifications).not.toHaveBeenCalled();
    expect(emitBookingsChanged).not.toHaveBeenCalled();
  });
});
