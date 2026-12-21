import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  doublePrecision,
  timestamp,
  uniqueIndex,
  index,
  jsonb,
} from 'drizzle-orm/pg-core';

// 1. Roles & Permissions (RBAC)
export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(), // super_admin, admin, manager, employee
  name: text('name').notNull(),
  description: text('description').default(''),
  isSystem: boolean('is_system').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const permissions = pgTable(
  'permissions',
  {
    id: serial('id').primaryKey(),
    roleId: integer('role_id')
      .references(() => roles.id, { onDelete: 'cascade' })
      .notNull(),
    module: text('module').notNull(), // dashboard, employees, customers, calls, visits, tracking, attendance, leaves, salary, reports, roles, settings, audit
    canView: boolean('can_view').default(false).notNull(),
    canCreate: boolean('can_create').default(false).notNull(),
    canEdit: boolean('can_edit').default(false).notNull(),
    canDelete: boolean('can_delete').default(false).notNull(),
    canExport: boolean('can_export').default(false).notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    roleModuleIdx: uniqueIndex('permissions_role_module_idx').on(table.roleId, table.module),
  }),
);

// 2. Firebase Users link table (mandatory atomic upsert for Cloud SQL Auth)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default(''),
  roleId: integer('role_id').references(() => roles.id, { onDelete: 'set null' }),
  isActive: boolean('is_active').default(true).notNull(),
  lastLoginAt: timestamp('last_login_at').defaultNow(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 3. Admins table (backward-compatible with existing PostgreSQL CallTracker)
export const admins = pgTable('admins', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  mobile: text('mobile').default(''),
  passwordHash: text('password_hash').default(''),
  roleId: integer('role_id').references(() => roles.id, { onDelete: 'set null' }),
  firebaseUid: text('firebase_uid').unique(),
  status: text('status').default('active').notNull(), // active, inactive
  lastLoginAt: timestamp('last_login_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 4. Employees table
export interface PacsAssignmentRecord {
  fromPacsId: number | null;
  fromPacsCode: string;
  fromPacsName: string;
  toPacsId: number | null;
  toPacsCode: string;
  toPacsName: string;
  reason: string;
  transferredBy: string;
  transferredAt: string;
}

export const employees = pgTable(
  'employees',
  {
    id: serial('id').primaryKey(),
    employeeCode: text('employee_code').notNull().unique(),
    name: text('name').notNull(),
    fatherName: text('father_name').default(''),
    dateOfBirth: text('date_of_birth').default(''), // YYYY-MM-DD
    gender: text('gender').default(''), // Male, Female, Other
    mobile: text('mobile').notNull(),
    altMobile: text('alt_mobile').default(''),
    email: text('email').notNull().unique(),
    address: text('address').default(''),
    aadhaarNumber: text('aadhaar_number').default(''), // stored 12 digits; masked on list/export
    panNumber: text('pan_number').default(''), // stored uppercase 10-char; masked on list/export
    dateOfJoining: text('date_of_joining').default(''), // YYYY-MM-DD
    department: text('department').default('Field Sales'),
    designation: text('designation').default('Executive'),
    passwordHash: text('password_hash').default(''),
    profilePhoto: text('profile_photo').default(''),
    status: text('status').default('active').notNull(), // active, inactive
    emergencyContact: text('emergency_contact').default(''),
    documentsJson: jsonb('documents_json').$type<Array<{ name: string; type: string; url: string; uploadedAt: string }>>().default([]),
    basicSalary: doublePrecision('basic_salary').default(0).notNull(),
    defaultAllowances: doublePrecision('default_allowances').default(0).notNull(),
    pacsId: integer('pacs_id'),
    pacsHistoryJson: jsonb('pacs_history_json').$type<PacsAssignmentRecord[]>().default([]),
    roleId: integer('role_id').references(() => roles.id, { onDelete: 'set null' }),
    firebaseUid: text('firebase_uid').unique(),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('employees_status_idx').on(table.status),
    deptIdx: index('employees_dept_idx').on(table.department),
    designationIdx: index('employees_designation_idx').on(table.designation),
    pacsIdx: index('employees_pacs_idx').on(table.pacsId),
  }),
);

// 5. PACS (Primary Agricultural Co-operative Credit Societies) table
// Reuses the existing `customers` table & foreign keys with zero table/column duplication.
export interface PacsDocumentRecord {
  id: string;
  category:
    | 'Registration Certificate'
    | 'PAN Card'
    | 'GST Certificate'
    | 'Audit Report'
    | 'Other PACS Documents';
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedBy: string;
  uploadedAt: string;
}

export const customers = pgTable(
  'customers',
  {
    id: serial('id').primaryKey(),
    customerCode: text('customer_code').notNull().unique(), // PACS ID (e.g., PACS-0001)
    name: text('name').notNull(), // PACS Name
    shortName: text('short_name').default(''), // PACS Short Name
    registrationNumber: text('registration_number').default(''), // PACS Registration Number
    registrationDate: text('registration_date').default(''), // YYYY-MM-DD
    pacsType: text('pacs_type').default('Multipurpose PACS'), // PACS Type
    category: text('category').default('A-Class'), // Society Category (A/B/C/D, Multipurpose, etc.)
    status: text('status').default('active').notNull(), // active, inactive

    // Contact Details
    mobile: text('mobile').notNull(), // Official Mobile Number
    altMobile: text('alt_mobile').default(''), // Alternative Mobile Number
    email: text('email').default(''), // Official Email ID
    website: text('website').default(''), // Website

    // Address Details
    doorNumber: text('door_number').default(''),
    street: text('street').default(''),
    address: text('address').default(''), // Combined / Full address (backward-compatible)
    area: text('area').default(''), // Locality / Area
    city: text('city').default(''), // Village / Town
    taluk: text('taluk').default(''), // Taluk
    district: text('district').default(''),
    state: text('state').default(''),
    pinCode: text('pin_code').default(''),

    // Legal & Tax Details
    panNumber: text('pan_number').default(''),
    gstNumber: text('gst_number').default(''),
    tanNumber: text('tan_number').default(''),
    coopCertNumber: text('coop_cert_number').default(''),
    licenseDetails: text('license_details').default(''),

    // Management Details
    presidentName: text('president_name').default(''),
    secretaryName: text('secretary_name').default(''),
    ceoName: text('ceo_name').default(''),
    contactPersonName: text('contact_person_name').default(''),
    contactPersonMobile: text('contact_person_mobile').default(''),

    // Bank Details
    bankName: text('bank_name').default(''),
    branchName: text('branch_name').default(''),
    accountHolderName: text('account_holder_name').default(''),
    accountNumber: text('account_number').default(''),
    ifscCode: text('ifsc_code').default(''),

    // Documents
    documentsJson: jsonb('documents_json').$type<PacsDocumentRecord[]>().default([]),

    remarks: text('remarks').default(''),
    assignedEmployeeId: integer('assigned_employee_id').references(() => employees.id, { onDelete: 'set null' }),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    mobileIdx: index('customers_mobile_idx').on(table.mobile),
    cityIdx: index('customers_city_idx').on(table.city),
    districtIdx: index('customers_district_idx').on(table.district),
    regIdx: index('customers_reg_no_idx').on(table.registrationNumber),
    statusIdx: index('customers_status_idx').on(table.status),
  }),
);

// 5b. Call Log Reason Master
export const callLogReasons = pgTable(
  'call_log_reasons',
  {
    id: serial('id').primaryKey(),
    reasonName: text('reason_name').notNull().unique(),
    description: text('description').default(''),
    status: text('status').default('active').notNull(), // active, inactive
    createdBy: text('created_by').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    statusIdx: index('call_log_reasons_status_idx').on(table.status),
  }),
);

export interface CallLogHistoryEntry {
  action: 'STARTED' | 'UPDATED' | 'CLOSED' | 'REOPENED';
  actorType: string;
  actorId: number | null;
  actorName: string;
  timestamp: string;
  details: string;
  previousCheckOutTime?: string;
  previousDurationMinutes?: number | null;
}

// 6. Calls table (PACS Visit-based Call Log & Issue Resolution System)
export const calls = pgTable(
  'calls',
  {
    id: serial('id').primaryKey(),
    callLogCode: text('call_log_code').default(''), // CL-0001 auto-generated
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    customerName: text('customer_name').notNull(),
    customerMobile: text('customer_mobile').notNull(),
    employeeId: integer('employee_id').references(() => employees.id, { onDelete: 'set null' }),
    reasonId: integer('reason_id').references(() => callLogReasons.id, { onDelete: 'set null' }),
    reasonName: text('reason_name').default(''),
    callDate: text('call_date').notNull(), // Visit Date YYYY-MM-DD
    callTime: text('call_time').notNull(), // Check-in Time HH:mm
    checkInAt: timestamp('check_in_at'), // Server-side exact check-in timestamp
    checkOutAt: timestamp('check_out_at'), // Server-side exact check-out timestamp
    checkOutTime: text('check_out_time').default(''), // Check-out Time HH:mm
    visitDurationMinutes: integer('visit_duration_minutes'), // Auto-calculated duration in minutes
    visitId: integer('visit_id'), // Linked customer_visits.id
    checkInLat: doublePrecision('check_in_lat'),
    checkInLng: doublePrecision('check_in_lng'),
    checkInAccuracy: doublePrecision('check_in_accuracy'), // meters
    checkInGpsAt: timestamp('check_in_gps_at'),
    checkInGpsStatus: text('check_in_gps_status').default(''), // captured, denied, unavailable, timeout
    checkOutLat: doublePrecision('check_out_lat'),
    checkOutLng: doublePrecision('check_out_lng'),
    checkOutAccuracy: doublePrecision('check_out_accuracy'), // meters
    checkOutGpsAt: timestamp('check_out_gps_at'),
    checkOutGpsStatus: text('check_out_gps_status').default(''), // captured, denied, unavailable, timeout
    callType: text('call_type').default('PACS Visit').notNull(), // PACS Visit (legacy: Outbound, Inbound, Follow-up)
    callPurpose: text('call_purpose').default(''),
    description: text('description').default(''),
    status: text('status').default('Open').notNull(), // Open, Closed (legacy preserved)
    startAttachmentUrl: text('start_attachment_url').default(''),
    solution: text('solution').default(''), // Mandatory when closing
    closingRemarks: text('closing_remarks').default(''),
    closeAttachmentUrl: text('close_attachment_url').default(''),
    closedById: integer('closed_by_id'),
    closedByName: text('closed_by_name').default(''),
    closedAt: timestamp('closed_at'),
    reopenedCount: integer('reopened_count').default(0).notNull(),
    reopenedBy: text('reopened_by').default(''),
    reopenedAt: timestamp('reopened_at'),
    reopenReason: text('reopen_reason').default(''),
    historyJson: jsonb('history_json').$type<CallLogHistoryEntry[]>().default([]),
    nextFollowupDate: text('next_followup_date').default(''),
    nextFollowupTime: text('next_followup_time').default(''),
    remarks: text('remarks').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    callDateIdx: index('calls_date_idx').on(table.callDate),
    callStatusIdx: index('calls_status_idx').on(table.status),
    callEmpIdx: index('calls_emp_idx').on(table.employeeId),
    callCustIdx: index('calls_customer_idx').on(table.customerId),
    callReasonIdx: index('calls_reason_idx').on(table.reasonId),
  }),
);

// 7. Follow-ups table
export const followups = pgTable(
  'followups',
  {
    id: serial('id').primaryKey(),
    callId: integer('call_id').references(() => calls.id, { onDelete: 'cascade' }),
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    employeeId: integer('employee_id').references(() => employees.id, { onDelete: 'set null' }),
    followupDate: text('followup_date').notNull(),
    followupTime: text('followup_time').default('10:00'),
    priority: text('priority').default('Normal').notNull(), // High, Normal, Low
    status: text('status').default('Pending').notNull(), // Pending, Completed, Missed, Cancelled
    notes: text('notes').default(''),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    dateIdx: index('followups_date_idx').on(table.followupDate),
    statusIdx: index('followups_status_idx').on(table.status),
  }),
);

// 8. Customer Visits table
export const customerVisits = pgTable(
  'customer_visits',
  {
    id: serial('id').primaryKey(),
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    customerName: text('customer_name').default(''),
    employeeId: integer('employee_id').references(() => employees.id, { onDelete: 'set null' }),
    locationAddress: text('location_address').default(''),
    visitDate: text('visit_date').notNull(), // YYYY-MM-DD
    visitTime: text('visit_time').notNull(), // HH:mm
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    purpose: text('purpose').default(''),
    description: text('description').default(''),
    status: text('status').default('Completed').notNull(), // Completed, Pending, Customer Not Available, Rescheduled, Cancelled (legacy: Scheduled, In Progress, Customer Unavailable)
    customerFeedback: text('customer_feedback').default(''),
    remarks: text('remarks').default(''),
    photoUrl: text('photo_url').default(''),
    checkInTime: text('check_in_time').default(''),
    checkOutTime: text('check_out_time').default(''),
    checkInAt: timestamp('check_in_at'),
    checkOutAt: timestamp('check_out_at'),
    checkInAccuracy: doublePrecision('check_in_accuracy'),
    checkOutLat: doublePrecision('check_out_lat'),
    checkOutLng: doublePrecision('check_out_lng'),
    checkOutAccuracy: doublePrecision('check_out_accuracy'),
    visitDurationMinutes: integer('visit_duration_minutes'),
    callLogId: integer('call_log_id'), // Linked calls.id
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    visitDateIdx: index('visits_date_idx').on(table.visitDate),
    visitEmpIdx: index('visits_emp_idx').on(table.employeeId),
  }),
);

// 9. Attendance table
export const attendance = pgTable(
  'attendance',
  {
    id: serial('id').primaryKey(),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    attendanceDate: text('attendance_date').notNull(), // YYYY-MM-DD
    checkInTime: text('check_in_time').default(''),
    checkOutTime: text('check_out_time').default(''),
    checkInLat: doublePrecision('check_in_lat'),
    checkInLng: doublePrecision('check_in_lng'),
    checkInAccuracy: doublePrecision('check_in_accuracy'),
    checkInGpsStatus: text('check_in_gps_status').default(''),
    checkOutLat: doublePrecision('check_out_lat'),
    checkOutLng: doublePrecision('check_out_lng'),
    checkOutAccuracy: doublePrecision('check_out_accuracy'),
    checkOutGpsStatus: text('check_out_gps_status').default(''),
    workingHours: doublePrecision('working_hours').default(0).notNull(),
    status: text('status').default('Present').notNull(), // Present, Absent, Half Day, Late, Holiday, Leave
    isLate: boolean('is_late').default(false).notNull(),
    lateMinutes: integer('late_minutes').default(0).notNull(),
    isEarlyCheckout: boolean('is_early_checkout').default(false).notNull(),
    earlyMinutes: integer('early_minutes').default(0).notNull(),
    checkInAddress: text('check_in_address').default(''),
    checkOutAddress: text('check_out_address').default(''),
    isCorrected: boolean('is_corrected').default(false).notNull(),
    updatedBy: text('updated_by').default(''),
    pacsId: integer('pacs_id').references(() => customers.id, { onDelete: 'set null' }),
    notes: text('notes').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    empDateIdx: uniqueIndex('attendance_emp_date_idx').on(table.employeeId, table.attendanceDate),
    dateIdx: index('attendance_date_idx').on(table.attendanceDate),
    pacsIdx: index('attendance_pacs_idx').on(table.pacsId),
  }),
);

// 9b. Holidays table
export const holidays = pgTable(
  'holidays',
  {
    id: serial('id').primaryKey(),
    holidayDate: text('holiday_date').notNull().unique(), // YYYY-MM-DD
    name: text('name').notNull(),
    description: text('description').default(''),
    holidayType: text('holiday_type').default('Public').notNull(), // Public, Company, Optional
    createdBy: text('created_by').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    holidayDateIdx: index('holidays_date_idx').on(table.holidayDate),
  }),
);

// 10. Leave Requests table
export const leaveRequests = pgTable(
  'leave_requests',
  {
    id: serial('id').primaryKey(),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    leaveType: text('leave_type').notNull(), // Casual, Sick, Earned, Unpaid, Emergency
    fromDate: text('from_date').notNull(),
    toDate: text('to_date').notNull(),
    daysCount: doublePrecision('days_count').default(1).notNull(),
    reason: text('reason').default(''),
    status: text('status').default('Pending').notNull(), // Pending, Approved, Rejected
    reviewedBy: text('reviewed_by').default(''),
    reviewedAt: timestamp('reviewed_at'),
    reviewNote: text('review_note').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    empIdx: index('leave_emp_idx').on(table.employeeId),
    statusIdx: index('leave_status_idx').on(table.status),
  }),
);

// 11. Salary / Payroll table
export const salary = pgTable(
  'salary',
  {
    id: serial('id').primaryKey(),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    month: integer('month').notNull(), // 1-12
    year: integer('year').notNull(),
    basicSalary: doublePrecision('basic_salary').default(0).notNull(),
    allowances: doublePrecision('allowances').default(0).notNull(),
    incentives: doublePrecision('incentives').default(0).notNull(),
    overtime: doublePrecision('overtime').default(0).notNull(),
    deductions: doublePrecision('deductions').default(0).notNull(),
    advanceSalary: doublePrecision('advance_salary').default(0).notNull(),
    otherPayments: doublePrecision('other_payments').default(0).notNull(),
    workingDays: doublePrecision('working_days').default(26).notNull(),
    presentDays: doublePrecision('present_days').default(0).notNull(),
    halfDays: doublePrecision('half_days').default(0).notNull(),
    absentDays: doublePrecision('absent_days').default(0).notNull(),
    attendanceDeduction: doublePrecision('attendance_deduction').default(0).notNull(),
    netSalary: doublePrecision('net_salary').default(0).notNull(),
    paymentStatus: text('payment_status').default('Pending').notNull(), // Pending, Partial, Paid
    notes: text('notes').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    empMonthYearIdx: uniqueIndex('salary_emp_month_year_idx').on(table.employeeId, table.month, table.year),
  }),
);

// 12. Salary Payments table
export const salaryPayments = pgTable('salary_payments', {
  id: serial('id').primaryKey(),
  salaryId: integer('salary_id')
    .references(() => salary.id, { onDelete: 'cascade' })
    .notNull(),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  amount: doublePrecision('amount').notNull(),
  paymentDate: text('payment_date').notNull(),
  paymentMethod: text('payment_method').default('Bank Transfer').notNull(), // Bank Transfer, UPI, Cash, Cheque
  referenceNo: text('reference_no').default(''),
  status: text('status').default('Completed').notNull(),
  notes: text('notes').default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 13. Employee Locations table (GPS tracking history)
export const employeeLocations = pgTable(
  'employee_locations',
  {
    id: serial('id').primaryKey(),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    accuracy: doublePrecision('accuracy'),
    speed: doublePrecision('speed'),
    heading: doublePrecision('heading'),
    batteryLevel: integer('battery_level'),
    isTracking: boolean('is_tracking').default(true).notNull(),
    addressLabel: text('address_label').default(''),
    recordedAt: timestamp('recorded_at').defaultNow().notNull(),
  },
  (table) => ({
    empRecordedIdx: index('emp_locations_emp_time_idx').on(table.employeeId, table.recordedAt),
  }),
);

// 14. Employee Sessions table (JWT / Session revocation & Force Logout)
export const employeeSessions = pgTable(
  'employee_sessions',
  {
    id: serial('id').primaryKey(),
    userType: text('user_type').notNull(), // admin, employee, firebase
    adminId: integer('admin_id').references(() => admins.id, { onDelete: 'cascade' }),
    employeeId: integer('employee_id').references(() => employees.id, { onDelete: 'cascade' }),
    email: text('email').default(''),
    displayName: text('display_name').default(''),
    tokenId: text('token_id').notNull().unique(),
    ipAddress: text('ip_address').default(''),
    userAgent: text('user_agent').default(''),
    loginAt: timestamp('login_at').defaultNow().notNull(),
    lastActivityAt: timestamp('last_activity_at').defaultNow().notNull(),
    logoutAt: timestamp('logout_at'),
    isActive: boolean('is_active').default(true).notNull(),
  },
  (table) => ({
    tokenIdx: index('sessions_token_idx').on(table.tokenId),
    activeIdx: index('sessions_active_idx').on(table.isActive),
  }),
);

// 15. Notifications table
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    recipientType: text('recipient_type').default('all').notNull(), // all, admin, employee
    recipientId: integer('recipient_id'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    type: text('type').default('info').notNull(), // info, followup, leave, alert, announcement
    linkModule: text('link_module').default(''),
    isRead: boolean('is_read').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    recipientIdx: index('notifications_recipient_idx').on(table.recipientType, table.recipientId),
  }),
);

// 16. Audit Logs table
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorType: text('actor_type').default('system').notNull(),
    actorId: integer('actor_id'),
    actorEmail: text('actor_email').default(''),
    actorName: text('actor_name').default(''),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').default(''),
    details: text('details').default(''),
    ipAddress: text('ip_address').default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    createdIdx: index('audit_logs_created_idx').on(table.createdAt),
    entityIdx: index('audit_logs_entity_idx').on(table.entityType),
  }),
);

// 17. Application Settings table
export const appSettings = pgTable('app_settings', {
  id: serial('id').primaryKey(),
  settingKey: text('setting_key').notNull().unique(),
  settingValue: jsonb('setting_value').$type<Record<string, unknown>>().default({}).notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
