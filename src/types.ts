export interface ModulePerm {
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
}

export interface AuthUser {
  userType: 'admin' | 'employee';
  id: number;
  uid?: string;
  email: string;
  name: string;
  employeeCode?: string;
  pacsId?: number | null;
  pacsCode?: string;
  pacsName?: string;
  roleSlug: string;
  roleName: string;
  roleId?: number | null;
  permissions: Record<string, ModulePerm>;
}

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

export interface PacsDocument {
  id: string;
  name: string;
  category:
    | 'Registration Certificate'
    | 'PAN Card'
    | 'GST Certificate'
    | 'Audit Report'
    | 'Other PACS Documents'
    | string;
  mimeType: string;
  sizeBytes?: number;
  url: string;
  uploadedBy?: string;
  uploadedAt: string;
}

export interface Employee {
  id: number;
  employeeCode: string;
  name: string;
  fatherName?: string;
  dateOfBirth?: string;
  gender?: string;
  mobile: string;
  altMobile?: string;
  email: string;
  address: string;
  aadhaarNumber?: string;
  aadhaarMasked?: string;
  hasAadhaar?: boolean;
  panNumber?: string;
  panMasked?: string;
  hasPan?: boolean;
  dateOfJoining: string;
  department: string;
  designation: string;
  profilePhoto: string;
  status: 'active' | 'inactive';
  emergencyContact: string;
  documentsJson: Array<{ name: string; type: string; url: string; uploadedAt: string }>;
  pacsHistoryJson?: PacsAssignmentRecord[];
  basicSalary: number;
  defaultAllowances: number;
  roleId: number | null;
  pacsId?: number | null;
  pacsCode?: string;
  pacsName?: string;
  pacsDistrict?: string;
  pacsRegNo?: string;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Customer {
  id: number;
  customerCode: string;
  pacsId?: string;
  name: string;
  pacsName?: string;
  shortName?: string;
  registrationNumber?: string;
  registrationDate?: string;
  pacsType?: string;
  category: string;
  status: 'active' | 'inactive' | 'lead';
  // Address Details
  doorNumber?: string;
  street?: string;
  area: string;
  city: string;
  taluk?: string;
  district: string;
  state?: string;
  pinCode: string;
  address: string;
  // Contact Details
  mobile: string;
  altMobile: string;
  email?: string;
  website?: string;
  // Legal & Tax Details
  panNumber?: string;
  gstNumber?: string;
  tanNumber?: string;
  coopCertNumber?: string;
  licenseDetails?: string;
  // Management Details
  presidentName?: string;
  secretaryName?: string;
  ceoName?: string;
  contactPersonName?: string;
  contactPersonMobile?: string;
  // Bank Details
  bankName?: string;
  branchName?: string;
  accountHolderName?: string;
  accountNumber?: string;
  ifscCode?: string;
  // Documents & Meta
  documentsJson?: PacsDocument[];
  remarks: string;
  assignedEmployeeId: number | null;
  latitude: number | null;
  longitude: number | null;
  createdAt: string;
  updatedAt?: string;
}

export type PacsRecord = Customer;

export interface CallLogReason {
  id: number;
  reasonName: string;
  description: string;
  status: 'active' | 'inactive';
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CallLogHistoryEntry {
  action: 'STARTED' | 'UPDATED' | 'CLOSED' | 'REOPENED' | string;
  actorType: string;
  actorId: number | null;
  actorName: string;
  timestamp: string;
  details: string;
  previousCheckOutTime?: string;
  previousDurationMinutes?: number | null;
}

export interface CallRecord {
  id: number;
  callCode?: string;
  callLogCode?: string;
  customerId: number | null;
  customerName: string;
  customerMobile: string;
  pacsCode?: string;
  pacsName?: string;
  pacsDistrict?: string;
  employeeId: number | null;
  employeeCode?: string;
  employeeName?: string;
  reasonId?: number | null;
  reasonName?: string;
  callDate: string;
  callTime: string;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  checkInTime?: string;
  checkOutTime?: string;
  visitDurationMinutes?: number | null;
  visitDurationLabel?: string;
  visitId?: number | null;
  checkInLat?: number | null;
  checkInLng?: number | null;
  checkInAccuracy?: number | null;
  checkInGpsAt?: string | null;
  checkInGpsStatus?: string;
  checkOutLat?: number | null;
  checkOutLng?: number | null;
  checkOutAccuracy?: number | null;
  checkOutGpsAt?: string | null;
  checkOutGpsStatus?: string;
  pacsLatitude?: number | null;
  pacsLongitude?: number | null;
  startAttachmentUrl?: string;
  solution?: string;
  closingRemarks?: string;
  closeAttachmentUrl?: string;
  closedById?: number | null;
  closedByName?: string;
  closedAt?: string | null;
  reopenedCount?: number;
  reopenedBy?: string;
  reopenedAt?: string | null;
  reopenReason?: string;
  historyJson?: CallLogHistoryEntry[];
  callType: 'Incoming' | 'Outgoing' | 'Outbound' | 'Inbound' | 'Follow-up' | string;
  callPurpose: string;
  description: string;
  status: string;
  nextFollowupDate: string;
  nextFollowupTime: string;
  remarks: string;
  isOpen?: boolean;
  isClosed?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface FollowupRecord {
  id: number;
  callId: number | null;
  customerId: number | null;
  customerName?: string;
  customerMobile?: string;
  pacsCode?: string;
  pacsName?: string;
  employeeId: number | null;
  employeeName?: string;
  followupDate: string;
  followupTime: string;
  priority: string;
  status: string;
  notes: string;
  completedAt: string | null;
  callPurpose?: string;
  previousCallStatus?: string;
  previousCallDate?: string;
  isOverdue?: boolean;
  isToday?: boolean;
}

export interface VisitRecord {
  id: number;
  visitCode?: string;
  customerId: number | null;
  customerName: string;
  customerMobile?: string;
  pacsCode?: string;
  pacsName?: string;
  employeeId: number | null;
  employeeName?: string;
  locationAddress: string;
  visitDate: string;
  visitTime: string;
  latitude: number | null;
  longitude: number | null;
  purpose: string;
  description?: string;
  status: string;
  customerFeedback?: string;
  remarks: string;
  photoUrl: string;
  checkInTime?: string;
  checkOutTime?: string;
  checkInAccuracy?: number | null;
  checkOutLat?: number | null;
  checkOutLng?: number | null;
  checkOutAccuracy?: number | null;
  visitDurationMinutes?: number | null;
  callLogId?: number | null;
  createdAt: string;
  updatedAt?: string;
}

export interface LocationPoint {
  id: number;
  employeeId: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  batteryLevel: number | null;
  isTracking: boolean;
  addressLabel: string;
  recordedAt: string;
}

export interface FleetMember {
  employee: {
    id: number;
    name: string;
    employeeCode: string;
    department: string;
    designation: string;
    mobile: string;
    status: string;
  };
  latestLocation: LocationPoint | null;
  liveStatus: 'online' | 'stale' | 'offline';
}

export interface AttendanceRecord {
  id: number;
  employeeId: number;
  employeeName?: string;
  employeeCode?: string;
  department?: string;
  pacsId?: number | null;
  pacsCode?: string;
  pacsName?: string;
  attendanceDate: string;
  checkInTime: string;
  checkOutTime: string;
  checkInLat: number | null;
  checkInLng: number | null;
  checkInAccuracy?: number | null;
  checkInGpsStatus?: string;
  checkOutLat: number | null;
  checkOutLng: number | null;
  checkOutAccuracy?: number | null;
  checkOutGpsStatus?: string;
  workingHours: number;
  status: string;
  isLate: boolean;
  lateMinutes?: number;
  isEarlyCheckout: boolean;
  earlyMinutes?: number;
  checkInAddress?: string;
  checkOutAddress?: string;
  isCorrected?: boolean;
  updatedBy?: string;
  notes: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface HolidayRecord {
  id: number;
  holidayDate: string;
  name: string;
  description: string;
  holidayType: string;
  createdBy: string;
  createdAt: string;
}

export interface LeaveRecord {
  id: number;
  employeeId: number;
  employeeName?: string;
  employeeCode?: string;
  leaveType: string;
  fromDate: string;
  toDate: string;
  daysCount: number;
  reason: string;
  status: string;
  reviewedBy: string;
  reviewedAt: string | null;
  reviewNote: string;
  createdAt: string;
}

export interface SalaryRecord {
  id: number;
  employeeId: number;
  employeeName?: string;
  employeeCode?: string;
  department?: string;
  designation?: string;
  month: number;
  year: number;
  basicSalary: number;
  allowances: number;
  incentives: number;
  overtime?: number;
  deductions: number;
  advanceSalary: number;
  otherPayments: number;
  workingDays: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  attendanceDeduction: number;
  netSalary: number;
  paymentStatus: string;
  paidAmount?: number;
  paymentDate?: string;
  paymentMethod?: string;
  notes: string;
}

export interface SalaryPayment {
  id: number;
  salaryId: number;
  employeeId: number;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  referenceNo: string;
  status: string;
  notes: string;
}

export interface NotificationItem {
  id: number;
  recipientType: string;
  recipientId: number | null;
  title: string;
  message: string;
  type: string;
  linkModule: string;
  isRead: boolean;
  createdAt: string;
}

export interface RoleRecord {
  id: number;
  slug: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: Array<{
    module: string;
    canView: boolean;
    canCreate: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canExport: boolean;
  }>;
}

export interface AdminUser {
  id: number;
  name: string;
  email: string;
  mobile: string;
  roleId: number | null;
  status: string;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface SessionRecord {
  id: number;
  userType: string;
  email: string;
  displayName: string;
  ipAddress: string;
  userAgent: string;
  loginAt: string;
  lastActivityAt: string;
  logoutAt: string | null;
  isActive: boolean;
}

export interface AuditLogRecord {
  id: number;
  actorType: string;
  actorEmail: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  ipAddress: string;
  createdAt: string;
}

export type NavSection =
  | 'dashboard'
  | 'employees'
  | 'customers'
  | 'calls'
  | 'visits'
  | 'tracking'
  | 'attendance'
  | 'leaves'
  | 'salary'
  | 'reports'
  | 'roles'
  | 'settings'
  | 'audit'
  | 'mobile';
