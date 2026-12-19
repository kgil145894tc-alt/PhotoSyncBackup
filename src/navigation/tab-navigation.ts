export type ClientTabRoute =
  | "/home"
  | "/services"
  | "/book"
  | "/about"
  | "/profile";

export type PhotographerTabRoute =
  | "/photographer"
  | "/photographer/calendar-slots"
  | "/photographer/requests"
  | "/photographer/calendar"
  | "/photographer/services"
  | "/photographer/staff"
  | "/photographer/clients"
  | "/photographer/profile";

export type TabRoute = ClientTabRoute | PhotographerTabRoute;

export type TabIconName =
  | "home"
  | "services"
  | "book"
  | "about"
  | "profile"
  | "dashboard"
  | "requests"
  | "calendar"
  | "staff"
  | "clients"
  | "notifications";

export type TabItem = {
  accessibilityLabel: string;
  icon: TabIconName;
  label: string;
  route: TabRoute;
};

export const CLIENT_TAB_ITEMS: TabItem[] = [
  {
    accessibilityLabel: "Home page",
    icon: "home",
    label: "HOME",
    route: "/home",
  },
  {
    accessibilityLabel: "Services",
    icon: "services",
    label: "SERVICES",
    route: "/services",
  },
  {
    accessibilityLabel: "Booking",
    icon: "book",
    label: "BOOKING",
    route: "/book",
  },
  {
    accessibilityLabel: "About us",
    icon: "about",
    label: "ABOUT",
    route: "/about",
  },
  {
    accessibilityLabel: "Profile",
    icon: "profile",
    label: "PROFILE",
    route: "/profile",
  },
];

export const PHOTOGRAPHER_TAB_ITEMS: TabItem[] = [
  {
    accessibilityLabel: "Admin home",
    icon: "home",
    label: "HOME",
    route: "/photographer",
  },
  {
    accessibilityLabel: "Booking requests",
    icon: "requests",
    label: "REQUESTS",
    route: "/photographer/requests",
  },
  {
    accessibilityLabel: "Calendar",
    icon: "calendar",
    label: "CALENDAR",
    route: "/photographer/calendar",
  },
  {
    accessibilityLabel: "Services",
    icon: "services",
    label: "SERVICES",
    route: "/photographer/services",
  },
  {
    accessibilityLabel: "Staff",
    icon: "staff",
    label: "STAFF",
    route: "/photographer/staff",
  },
  {
    accessibilityLabel: "Client Management",
    icon: "clients",
    label: "CLIENTS",
    route: "/photographer/clients",
  },
  {
    accessibilityLabel: "Profile",
    icon: "profile",
    label: "PROFILE",
    route: "/photographer/profile",
  },
];

export function getTabItems(pathname: string): TabItem[] {
  return pathname.startsWith("/photographer")
    ? PHOTOGRAPHER_TAB_ITEMS
    : CLIENT_TAB_ITEMS;
}

export function getTabRouteIndex(pathname: string): number {
  const tabItems = getTabItems(pathname);

  if (pathname === "/photographer/calendar-slots") {
    return tabItems.findIndex(
      (item) => item.route === "/photographer/calendar",
    );
  }

  const exactIndex = tabItems.findIndex((item) => pathname === item.route);

  if (exactIndex >= 0) {
    return exactIndex;
  }

  return tabItems.findIndex((item) => isPathInTabRoute(pathname, item.route));
}

export function isPathInTabSection(pathname: string): boolean {
  return getTabItems(pathname).some((item) =>
    isPathInTabRoute(pathname, item.route),
  );
}

export function usesClientPageHeader(platform: string, width: number, fontScale: number) {
  return platform === 'web' && width / fontScale >= 1000;
}

export function getClientMessagesLauncherPlacement(desktop: boolean, navHeight: number) {
  return {
    right: 20,
    bottom: desktop ? 28 : navHeight + 16,
    size: desktop ? 72 : 54,
  };
}

export function isBottomNavVisible(pathname: string): boolean {
  return (
    getTabItems(pathname).some((item) => pathname === item.route) ||
    pathname === "/photographer/calendar-slots"
  );
}

function isPathInTabRoute(pathname: string, route: TabRoute): boolean {
  // The photographer dashboard matches only its exact route.
  // This prevents it from matching every other photographer page.
  if (route === "/photographer") {
    return pathname === route;
  }

  // Other tabs can also match their nested pages.
  return pathname === route || pathname.startsWith(`${route}/`);
}
