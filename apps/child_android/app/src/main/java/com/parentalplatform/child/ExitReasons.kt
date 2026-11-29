package com.parentalplatform.child

/**
 * Maps android.app.ApplicationExitInfo reasons (API 30+) to the server's end-reason codes (backend/src/mediaReasons.ts).
 * Constant values are copied from the platform so the mapping is unit-testable on the JVM.
 */
object ExitReasons {
    fun code(reason: Int): String = when (reason) {
        3 -> "process_killed:low_memory"                 // REASON_LOW_MEMORY
        4 -> "app_crashed:java"                          // REASON_CRASH
        5 -> "app_crashed:native"                        // REASON_CRASH_NATIVE
        6 -> "app_crashed:anr"                           // REASON_ANR
        7 -> "app_crashed:initialization"                // REASON_INITIALIZATION_FAILURE
        8 -> "permission_revoked"                        // REASON_PERMISSION_CHANGE
        9 -> "process_killed:excessive_resource_usage"   // REASON_EXCESSIVE_RESOURCE_USAGE
        10 -> "process_force_stopped"                    // REASON_USER_REQUESTED (force stop / clear data)
        11 -> "process_force_stopped:user_stopped"       // REASON_USER_STOPPED (Android 14 task manager "Stop")
        12 -> "process_killed:dependency_died"           // REASON_DEPENDENCY_DIED
        14 -> "process_killed:freezer"                   // REASON_FREEZER
        15 -> "process_killed:package_state_change"      // REASON_PACKAGE_STATE_CHANGE
        16 -> "process_killed:package_updated"           // REASON_PACKAGE_UPDATED
        2 -> "process_killed:signaled"                   // REASON_SIGNALED
        1 -> "process_killed:exit_self"                  // REASON_EXIT_SELF
        else -> "process_killed:other_$reason"
    }
}
