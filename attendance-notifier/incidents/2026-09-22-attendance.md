# Attendance discrepancy — investigation pending

Observed through authenticated website UI on September 22, 2026, around 14:04 IST. No punch, leave application, cancellation or historical-record mutation was performed during this investigation.

- Dashboard: September 4, 9, 16 marked absent; September 10, 15 marked leave; September 21 marked present.
- Today September 22: "You haven't punched in yet", normal Punch In button available.
- Leave Management: Total Leaves 0, Pending 0, Approved 0; "No leave requests found". This is inconsistent with the two leave-marked calendar days, but does not establish who changed the records.
- Historical date dialog (September 10) has disabled Punch In/Punch Out/Apply Leave controls. No supported correction action was exposed there.
- September 21 historical record: Punch In 09:08, Punch Out 18:22, Hours 9.7h. The prior September 21 live dashboard observation was "Punched in at 11:32". This discrepancy needs the website administrator's audit trail; neither screen alone establishes the actual worked times.
- Repository inspection: extension invokes normal attendance button clicks, reads calendar state, and sends separate notification API requests. No code path applies leave or writes historical attendance statuses. This does not establish whether an earlier scheduled punch was missed.

Still required: user's actual worked dates/times and any leave submissions; current extension schedule, enabled state and recent action logs; authoritative website attendance/audit records. Browser automation's policy blocks opening extension URLs, so extension settings/logs must be supplied through the user-facing extension UI. Do not work around that restriction.

Draft for the user to send to attendance administrator (not sent):

Please review my September attendance before payroll processing. The dashboard marks September 4, 9 and 16 absent and September 10 and 15 as leave, while Leave Management shows no leave requests. Please verify these dates against punch/access/work records and the attendance audit trail. September 21 also shows historical times different from the live dashboard observation. I will provide actual worked times and supporting evidence for any regularization request. Please confirm the correct records and any payroll impact after review.
