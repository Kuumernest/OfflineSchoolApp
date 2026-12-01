// web/src/types/index.ts

// ─────────────────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────────────────

/**
 * The five roles the API can issue, and the only five it will accept.
 *
 * Mirrors backend/src/config/roles.js, which is the authority — the server
 * canonicalises the role on every token and every login response, so nothing
 * outside this union ever reaches the client.
 *
 * "admin" was here and is gone. It was never a value the User schema could
 * store, so no account has ever held it; it merely made every roles array in
 * config/navigation.ts one item longer than it needed to be.
 */
export type UserRole =
  | "super_admin"
  | "school_admin"
  | "bursar"
  | "teacher"
  | "student";

export interface User {
  _id:               string;
  id?:               string;
  name:              string;
  email:             string;
  role:              UserRole;
  schoolId:          string;
  schoolName?:       string;
  // Some endpoints populate the school instead of sending a flat schoolName.
  school?:           { name?: string } | null;
  isActive:          boolean;
  mustResetPassword?: boolean;
  createdAt?:        string;
  updatedAt?:        string;
}

export interface AuthState {
  user:    User | null;
  token:   string | null;
  isAuth:  boolean;
}

export interface LoginPayload {
  email:    string;
  password: string;
}

export interface LoginResponse {
  success: boolean;
  token:   string;
  user:    User;
  message?: string;
}

// ─────────────────────────────────────────────────────────
// SCHOOL
// ─────────────────────────────────────────────────────────

export interface School {
  _id:            string;
  name:           string;
  address?:       string;
  phone?:         string;
  email?:         string;
  logo?:          string;
  motto?:         string;
  website?:       string;
  principalName?: string;
}

// ─────────────────────────────────────────────────────────
// CLASS
// ─────────────────────────────────────────────────────────

export interface Class {
  _id:        string;
  // Mongo exposes an `id` virtual next to `_id`; some list endpoints send only
  // that one, so callers legitimately read either.
  id?:        string;
  name:       string;
  level?:     string;
  section?:   string;
  schoolId:   string;
  isActive:   boolean;
  createdAt?: string;
  updatedAt?: string;
}

// Alias used in some service files
export type SchoolClass = Class;

// ─────────────────────────────────────────────────────────
// SUBJECT
// ─────────────────────────────────────────────────────────

export interface Subject {
  _id:        string;
  name:       string;
  code?:      string;
  /** Weighting toward the average; 1 = normal, 2 = counts double. */
  coefficient?: number;
  classId:    string;
  teacherId?: string;
  schoolId:   string;
  class?:     Class;
  teacher?:   User;
  createdAt?: string;
  updatedAt?: string;
}

// ─────────────────────────────────────────────────────────
// STUDENT
// ─────────────────────────────────────────────────────────

export interface Student {
  _id:      string;
  name:     string;
  email?:   string;
  phone?:   string;
  gender?:  string;
  classId?: string | null;
  schoolId: string;

  // ── Login identifier ──────────────────────────────────
  // Students log in using their enrollment number, not email.
  // Generated server-side when the application is approved.
  enrollmentNo?: string | null;

  // ── Legacy aliases ────────────────────────────────────
  // Both fields mirror enrollmentNo — kept for backwards
  // compatibility with older records and API responses.
  admissionNumber?: string;
  admissionNo?:     string | null;

  // ── Personal info ─────────────────────────────────────
  dateOfBirth?:  string;
  guardianName?: string | null;
  guardianPhone?: string | null;
  address?:      string | null;

  // ── Status ────────────────────────────────────────────
  // Matches backend enum: approved | pending | rejected | suspended
  status:   string;
  isActive: boolean;

  // Set when the account still holds its generated first password, so the UI
  // can surface "must reset" without a second request.
  mustResetPassword?: boolean;

  // ── Passport photo ────────────────────────────────────
  // As stored: "/uploads/photos/<id>-<hash>.jpg". Private — render it through
  // <StudentPhoto> / useAuthedImage, never a bare <img src>.
  photoUrl?: string | null;

  // ── Dates ─────────────────────────────────────────────
  enrolledAt?: string;
  createdAt?:  string;
  updatedAt?:  string;

  // ── Class (populated or lightweight shape) ────────────
  // Flat name sent by the list endpoints, which do not populate `class`.
  className?: string | null;

  class?: {
    _id?:  string | null;
    id?:   string;
    name:  string;
  } | null;
}

// ─────────────────────────────────────────────────────────
// TEACHER
// ─────────────────────────────────────────────────────────

export interface Teacher {
  _id:        string;
  name:       string;
  email:      string;
  /** The school's staff number (CODE-STF-NNN), issued by the server; null until then. */
  staffNo?:   string | null;
  phone?:     string;
  schoolId:   string;
  isActive:   boolean;
  subjects?:  Subject[];
  /** What the teacher filled in on their own profile screen; null until they save one. */
  profile?:   TeacherProfile | null;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * A teacher's own profile (users.teacherProfile), as the phone's profile
 * screen saves it — backend/src/services/teacherProfile.service.js. Every field
 * is free text; gender, qualification and employmentType hold codes
 * ("female", "masters", "full_time") the screens turn into words.
 */
export interface TeacherProfile {
  firstName?:         string;
  lastName?:          string;
  gender?:            string;
  dateOfBirth?:       string;
  nationalId?:        string;
  qualification?:     string;
  employmentType?:    string;
  joinDate?:          string;
  yearsOfExperience?: string;
  previousSchool?:    string;
  phone?:             string;
  alternatePhone?:    string;
  address?:           string;
  city?:              string;
  state?:             string;
  emergencyName?:     string;
  emergencyPhone?:    string;
  emergencyRelation?: string;
  bloodGroup?:        string;
  medicalConditions?: string;
  bio?:               string;
  completed?:         boolean;
  updatedAt?:         string;
}

// ─────────────────────────────────────────────────────────
// EXAM
// ─────────────────────────────────────────────────────────

export interface Exam {
  _id:              string;
  name:             string;
  type:             string;
  term:             string;
  academicYear:     string;
  classId?:         string;
  classIds?:        string[];
  schoolId:         string;
  status:           "draft" | "scheduled" | "ongoing" | "completed" | "published" | "archived";
  startDate?:       string;
  endDate?:         string;
  totalMarks:       number;
  passMark:         number;
  description?:     string;
  resultsPublished: boolean;
  createdAt?:       string;
  updatedAt?:       string;
}

export interface ExamSubject {
  _id:              string;
  examId:           string;
  subjectId:        string;
  teacherId?:       string;
  subjectName:      string;
  teacherName?:     string;
  maxScore:         number;
  passMark:         number;
  submissionStatus: string;
}

// ─────────────────────────────────────────────────────────
// ANNOUNCEMENT
// ─────────────────────────────────────────────────────────

export interface Announcement {
  _id:         string;
  title:       string;
  body:        string;
  audience:    string;
  priority:    "low" | "normal" | "high" | "urgent";
  isPinned:    boolean;
  isActive:    boolean;
  authorName?: string;
  createdAt?:  string;
  expiresAt?:  string;
}

// ─────────────────────────────────────────────────────────
// API RESPONSE WRAPPER
// ─────────────────────────────────────────────────────────

export interface ApiResponse<T> {
  success:  boolean;
  data?:    T;
  message?: string;
  error?:   string;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data:    T[];
  total:   number;
  page:    number;
  pages:   number;
}

// ─────────────────────────────────────────────────────────
// DASHBOARD
// ─────────────────────────────────────────────────────────

export interface DashboardStats {
  students: { total: number; active: number; new: number };
  teachers: { total: number; active: number };
  classes:  { total: number };
  exams:    { total: number; ongoing: number; completed: number };
}