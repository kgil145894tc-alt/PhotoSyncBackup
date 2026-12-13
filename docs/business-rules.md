# PhotoSync Business Rules

This document describes the business policies and operational rules followed by PhotoSync for Brian Cainglet Photography Studio.

These rules guide how the system handles client records, photography bookings, schedules, photographer assignments, and payments.

## 1. Client Accounts and Records

1. Clients must register and log in to access client booking features.
2. A newly registered client should have a corresponding client profile in the system.
3. Administrators can view and manage client records.
4. Administrators can import client information using the supported CSV import feature.
5. The current client import process matches imported email addresses to existing authenticated PhotoSync accounts. It does not create new login accounts for people who have not registered.
6. Client information must be handled securely and must only be accessible to authorized users.

## 2. Photography Service Categories

PhotoSync separates photography services into two categories.

### 2.1 Regular Photography Service

The regular photography services are:

- Self-Portrait Studio
- Portrait Photography
- Graduation Photography

Rules:

1. Regular bookings are assigned only to the studio owner or the owner's brother.
2. The secretary must not be automatically assigned to photography sessions.
3. A regular photography session must not exceed two hours.
4. The system must check the requested schedule before allowing a booking request to proceed.

### 2.2 Large Event Service

The large-event services are:

- Events Photography
- Prenup / Pre-Wedding Photography
- Wedding Photo Coverage
- Photo + Video Coverage

Rules:

1. Large-event bookings use Event Team 1.
2. Event Team 1 has the following roles:
   - Photographer
   - Videographer
   - Assistant Photographer
   - Assistant Videographer
   - Editor
3. Team members are assigned according to their designated event roles.
4. The client should be able to view the assigned event team or available assignment details when those details are provided by the studio.

**Note:** The classification of any service not listed above, including Birthday and Debut Photography, must be confirmed by the business before it is configured as a regular or large-event service.

## 3. Booking Requests

1. A client must be logged in to submit a booking request.
2. The client must provide the required booking information.
3. The client selects a photography service or package and provides a preferred booking date and time.
4. A submitted request is subject to administrator review.
5. Submitting a request does not automatically mean that the booking is approved.
6. The system must check schedule availability before a request is accepted for processing.
7. The system must prevent conflicting bookings from being approved for the same unavailable schedule.
8. The requested duration must follow the rules of the selected service category.

## 4. Booking Approval and Rejection

1. Administrators are responsible for reviewing booking requests.
2. Administrators may approve or reject a request.
3. A booking becomes confirmed only after the administrator approves it.
4. Rejected requests must be reflected in the client's booking status.
5. The client should be able to view the current status of their booking.
6. Booking status changes should be reflected consistently in the client and administrator interfaces.

## 5. Photographer and Event Team Assignments

1. Regular photography bookings must use the studio owner or the owner's brother as the assigned photographer.
2. Large-event bookings must use Event Team 1.
3. The secretary must not be included in automatic photography assignments.
4. Only active and eligible personnel should be available for assignment.
5. Assignments must follow the service category and the studio's staffing rules.
6. The system must consider existing assignments when checking availability.
7. Assignment information shown to clients must reflect the actual saved assignment.

## 6. Schedule and Availability

1. The system must check whether the requested date and time are available.
2. Existing approved bookings and relevant assignments must be considered when checking availability.
3. Conflicting bookings must not be approved.
4. Regular photography sessions must follow the two-hour maximum.
5. Large-event bookings must follow the duration and staffing requirements configured for their service or package.
6. Changes to booking schedules must be reflected in availability checks.

## 7. Payments

1. Clients must follow the payment instructions provided by the studio.
2. Submitted payment information is subject to administrator verification.
3. A payment must not be treated as verified until an authorized administrator confirms it.
4. Payment status should be visible to the client and administrator according to their permissions.
5. Payment records must be associated with the correct booking.

## 8. Cancellation

1. Clients may request cancellation of an approved booking through the available cancellation feature.
2. The system must reflect the cancellation status accurately.
3. Administrators may reject pending booking requests.
4. Rejection of a pending request and cancellation of an approved booking are different actions and must not be treated as the same status.
5. Any cancellation must be reflected in the booking schedule and availability checks according to the system's implemented rules.

## 9. Administrator Responsibilities

Administrators are responsible for:

- Reviewing booking requests.
- Approving or rejecting bookings.
- Managing client records.
- Importing eligible client information.
- Managing photographer records and active status.
- Maintaining event team personnel and roles.
- Assigning photographers and event teams.
- Checking schedules and booking conflicts.
- Verifying submitted payments.
- Keeping booking information accurate.

## 10. Data Security and Access

1. Clients must only access their own account and permitted booking information.
2. Administrative features must be restricted to authorized administrators.
3. Database access must follow the configured Supabase authentication and Row Level Security policies.
4. Sensitive credentials and service-role keys must never be exposed in client-side code or committed to the public repository.
5. The system must validate important booking and assignment rules on the trusted backend, not rely only on interface restrictions.

---

**Document:** PhotoSync Business Rules  
**System:** Photography Booking and Client Management System  
**Business:** Brian Cainglet Photography Studio
