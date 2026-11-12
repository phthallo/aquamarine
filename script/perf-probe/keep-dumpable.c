// LD_PRELOAD shim: ignores prctl(PR_SET_DUMPABLE, 0) so /proc/<pid>/smaps_rollup
// of the measured app stays readable for PSS. The release client turns
// dumpable off (src-tauri/src/memory.rs), which makes the kernel refuse
// that file to the same user. Memory use is unchanged.
#define _GNU_SOURCE
#include <stdarg.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

int prctl(int option, ...) {
  va_list ap;
  va_start(ap, option);
  unsigned long a2 = va_arg(ap, unsigned long), a3 = va_arg(ap, unsigned long);
  unsigned long a4 = va_arg(ap, unsigned long), a5 = va_arg(ap, unsigned long);
  va_end(ap);
  if (option == PR_SET_DUMPABLE && a2 == 0) return 0;
  return syscall(SYS_prctl, option, a2, a3, a4, a5);
}
