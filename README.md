# PhotoSync
## Photography Booking and Client Management System

PhotoSync is a web-based photography booking and client management system developed for Brian Cainglet Photography Studio in Tagum City, Philippines.

The system helps clients request photography services and track their bookings. It also provides administrators with tools to manage clients, bookings, payments, photographer assignments, and studio operations.

## Main Features

### Client Features
- Register and log in to a client account.
- View available photography services and packages.
- Submit photography booking requests.
- View booking details and booking status.
- Track assigned photographers or event team members.
- View payment information and booking updates.
- Manage personal profile information.

### Administrator Features
- View and manage client records.
- Import client information using a supported CSV file.
- Review booking requests.
- Approve or reject booking requests.
- Manage photographer records and active status.
- Assign photographers to regular bookings.
- Assign event team members to large-event bookings.
- Monitor booking schedules and availability.
- Review and verify submitted payments.

## Main System Flow

### Client Booking Flow
1. The client creates an account or logs in.
2. The client browses available photography services.
3. The client selects a service or package.
4. The client chooses a preferred booking date and time.
5. The client submits the booking request.
6. The administrator reviews the request.
7. The administrator approves or rejects the request.
8. Once approved, the booking is reflected in the booking schedule.
9. The client can view the booking status and assignment details.
10. The client follows the payment instructions and the administrator verifies the payment.

### Administrator Flow
1. The administrator logs in.
2. The administrator opens the dashboard.
3. The administrator reviews pending booking requests.
4. The administrator checks the requested schedule and availability.
5. The administrator approves or rejects the request.
6. For approved bookings, the appropriate photographer or event team is assigned according to the studio's business rules.
7. The administrator monitors payments and verifies submitted payment records.
8. The administrator manages client and photographer information.

## Photography Service Categories

### Regular Photography Service
- Self-Portrait Studio
- Portrait Photography
- Graduation Photography

Regular photography bookings are assigned only to the studio owner or the owner's brother.

### Large Event Service
- Events Photography
- Prenup / Pre-Wedding Photography
- Wedding Photo Coverage
- Photo + Video Coverage

Large-event bookings use Event Team 1 and its designated event roles.

## Technology Stack

- **Frontend:** Expo, React Native, Expo Router, React Native Web
- **Backend and Database:** Supabase
- **Database:** PostgreSQL
- **Testing:** Vitest
- **Containerization:** Docker and Docker Compose
- **Web Server:** Nginx

## Requirements

Before running the project, install:

- Node.js and npm
- Git
- Docker Desktop (if using Docker)
- A Supabase project with the required database configuration

## Installation and Setup

### 1. Clone the repository

```bash
git clone https://github.com/kgil145894tc-alt/PhotoSyncBackup.git
cd PhotoSyncBackup
```

### 2. Install dependencies

```bash
npm install
```

If the repository includes a `.env.example` file, use it as a reference to create your local `.env` file. Fill in the required Supabase configuration using your own project credentials.

**Important:** Never commit private API keys, passwords, or service-role keys to GitHub.

### 3. Run the development server

```bash
npm run web
```

Open the local address displayed in your terminal.

### 4. Run automated tests

```bash
npm test
```

### 5. Build the web application

```bash
npx expo export --platform web
```

The exported web files are generated in the `dist/` directory.

### 6. Run using Docker

Make sure Docker Desktop is running, then execute:

```bash
docker compose up --build -d
```

Open:

```text
http://localhost:8081
```

To stop the application:

```bash
docker compose down
```

To check the running containers:

```bash
docker compose ps
```

## Project Documentation

Additional project documentation is stored in the `docs/` folder.

- `docs/business-rules.md` – studio policies and booking rules.
- Other documentation in the folder covers technical information such as system workflows, database design, and Supabase configuration.

## Important Business Rules

- Regular photography sessions must not exceed two hours.
- Regular bookings are assigned only to the owner or the owner's brother.
- Large-event bookings use Event Team 1.
- The secretary is not assigned as a photographer.
- Booking requests must be reviewed by an administrator.
- Schedule availability must be checked to prevent conflicting bookings.
- Payment records must be verified by an administrator.

For the complete policies and conditions, see [`docs/business-rules.md`](docs/business-rules.md).

## Testing

PhotoSync uses Vitest for automated testing.

Run the test suite using:

```bash
npm test
```

Tests help verify important system functions, including booking availability, booking requests, photographer assignments, event assignments, and navigation.

## Project Repository

[PhotoSyncBackup on GitHub](https://github.com/kgil145894tc-alt/PhotoSyncBackup)

---

**PhotoSync – Photography Booking and Client Management System**  
Developed as an academic project.
