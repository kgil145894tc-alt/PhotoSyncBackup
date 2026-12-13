import { supabase } from '@/lib/supabase';

export type ActiveBookingSlot = {
  end_time: string;
  id: string;
  start_time: string;
};

type ActiveBookingSlotsResult =
  | {
      slots: ActiveBookingSlot[];
      success: true;
    }
  | {
      message: string;
      success: false;
    };

export async function getActiveBookingSlotsForDate(
  bookingDate: string,
  excludedBookingId?: string,
): Promise<ActiveBookingSlotsResult> {
  if (!supabase) {
    return { message: 'Supabase is not connected yet.', success: false };
  }

  const { data, error } = await supabase.rpc('get_active_booking_slots', {
    p_booking_date: bookingDate,
    p_excluded_booking_id: excludedBookingId ?? null,
  });

  if (error) {
    return {
      message:
        error.code === '42883'
          ? 'The active booking availability function is missing. Please run docs/supabase-booking-conflicts.sql in Supabase.'
          : error.message,
      success: false,
    };
  }

  return { slots: (data ?? []) as ActiveBookingSlot[], success: true };
}

type BookingWindow = { id: string; startTime: string; endTime: string };

export const regularBookingUnavailableMessage =
  'No regular photographer is available for this time. Please choose another available slot.';

export async function getAvailableRegularBookingWindowIds(
  bookingDate: string,
  windows: BookingWindow[],
  bufferMinutes: number,
  excludedBookingId?: string,
  serviceId?: string,
): Promise<Set<string>> {
  if (!windows.length) return new Set();
  if (!supabase) throw new Error('Supabase is not connected yet.');

  const args = {
    p_booking_date: bookingDate,
    p_buffer_minutes: bufferMinutes,
    p_excluded_booking_id: excludedBookingId ?? null,
    p_windows: windows.map(({ id, startTime, endTime }) => ({ id, start_time: startTime, end_time: endTime })),
  };
  const { data, error } = await (serviceId
    ? supabase.rpc('get_service_regular_booking_availability', { ...args, p_service_id: serviceId })
    : supabase.rpc('get_regular_booking_availability', args));

  if (error) throw error;
  return new Set(data as string[] | null);
}

export async function checkRegularBookingWindow(
  bookingDate: string,
  startTime: string,
  endTime: string,
  bufferMinutes: number,
  excludedBookingId?: string,
  serviceId?: string,
) {
  try {
    const ids = await getAvailableRegularBookingWindowIds(
      bookingDate, [{ id: 'requested', startTime, endTime }], bufferMinutes, excludedBookingId, serviceId,
    );
    return { success: ids.has('requested'), message: regularBookingUnavailableMessage };
  } catch {
    return { success: false, message: 'We could not check photographer availability. Please try again.' };
  }
}
