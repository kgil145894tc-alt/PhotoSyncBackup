import { type ServiceCategory } from '@/types/services';

export type BookingStatus = 'cancelled' | 'completed' | 'confirmed' | 'expired' | 'pending' | 'rejected';

export type AdminBookingRequest = {
  assignedPhotographer?: string;
  serviceCategory?: ServiceCategory | null;
  assignedEventTeam?: { name: string; members: string[] };
  bookingDate: string;
  createdAt?: string | null;
  clientAvatarUrl?: string | null;
  clientEmail: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  contactEmail: string;
  contactName: string;
  contactPhone: string;
  endTime: string;
  id: string;
  notes: string | null;
  packageInclusions: string[];
  packageImageUrl?: string | null;
  packageName: string;
  packagePrice: number;
  peopleCount: string;
  rejectionReason: string | null;
  serviceName: string;
  sessionTheme: string;
  shootLocation: string;
  specialRequests: string;
  startTime: string;
  status: BookingStatus;
};
