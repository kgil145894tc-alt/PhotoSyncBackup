import { type ImageSource } from 'expo-image';

export type ServiceSlug = string;

export type ServiceCategory = 'regular' | 'large_event';

export const serviceCategories = {
  regular: 'Regular Photography Service',
  large_event: 'Large Event Service',
} as const;

export const eventRoles = {
  photographer: 'Photographer',
  videographer: 'Videographer',
  assistant_photographer: 'Assistant Photographer',
  video_assistant: 'Assistant Videographer',
  same_day_editor: 'Editor (Same-Day Event)',
} as const;

export type EventRole = keyof typeof eventRoles;
export const eventPositionRoles = Object.keys(eventRoles) as EventRole[];

export type ServiceHighlight = {
  id: string;
  imageUrl: string;
  name: string;
  slug: ServiceSlug;
};

export type ServiceCatalogItem = {
  serviceCategory?: ServiceCategory | null;
  requiredEventRoles?: EventRole[];
  basePrice: number;
  bufferMinutes: number | null;
  cardDescription: string;
  cardTitle: string;
  category: string;
  description: string;
  durationMinutes: number | null;
  id: string;
  image: ImageSource;
  imageHeight: number;
  imageUrl?: string | null;
  isActive: boolean;
  minimumNoticeDays: number | null;
  name: string;
  packageCount: number;
  route?: `/services/${string}`;
  slug: ServiceSlug;
  titleSize?: number;
  top: number;
};

export type PackageCatalogItem = {
  serviceCategory?: ServiceCategory | null;
  badge?: string;
  bufferMinutes?: number | null;
  details: string;
  durationMinutes?: number | null;
  id: string;
  image: ImageSource;
  imageUrl?: string | null;
  inclusions: string[];
  isActive: boolean;
  minimumNoticeDays?: number | null;
  name: string;
  price: string;
  priceAmount: number;
  serviceId: string;
  top: number;
};

export type AdminServiceCatalog = {
  packages: PackageCatalogItem[];
  services: ServiceCatalogItem[];
};

export type ClientServiceCatalog = {
  packages: PackageCatalogItem[];
  services: ServiceCatalogItem[];
};
