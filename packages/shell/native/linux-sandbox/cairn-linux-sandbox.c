/*
 * cairn-linux-sandbox —— Linux 命令沙箱包装器（ADR-0054）。
 *
 * 在 exec 目标命令之前，对自身施加 Landlock（文件系统写入面）与 seccomp-bpf（网络与
 * 少量逃逸面）限制；限制由内核继承给所有子进程，且无法撤销。仅构建 x86_64。
 *
 * 用法：
 *   cairn-linux-sandbox --probe
 *   cairn-linux-sandbox --profile read-only|workspace-write \
 *     --network none|internet [--allow-write DIR]... -- COMMAND [ARG]...
 *
 * 失败时向 fd 3（若存在）写一行 JSON：{"code":"sandbox.setup_failed","message":"..."}，
 * 然后以 125 退出。fd 3 在 exec 前关闭，因此不会泄漏给被沙箱化的命令。
 * 这里的任何错误都不回退到“无沙箱执行”。
 *
 * 安全边界见 ADR-0054：读取不受限；Unix domain socket（Docker、D-Bus、X11）仍可访问；
 * Landlock 至少需要 ABI 2（Linux 5.19）。ABI 2 上用 seccomp 额外拒绝 truncate 系列
 * 系统调用，弥补 TRUNCATE 权限在 ABI 3 才出现的缺口。
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#if !defined(__x86_64__)
#error "cairn-linux-sandbox is built for x86_64 Linux only"
#endif

#ifndef SYS_landlock_create_ruleset
#define SYS_landlock_create_ruleset 444
#endif
#ifndef SYS_landlock_add_rule
#define SYS_landlock_add_rule 445
#endif
#ifndef SYS_landlock_restrict_self
#define SYS_landlock_restrict_self 446
#endif

#define LANDLOCK_CREATE_RULESET_VERSION (1U << 0)
#define LANDLOCK_RULE_PATH_BENEATH 1

/* 赋值语句右侧需要复合字面量（BPF_STMT/BPF_JUMP 的花括号形式只在声明中可用）。 */
#define SBPF_STMT(code, k) ((struct sock_filter){ (unsigned short)(code), 0, 0, (k) })
#define SBPF_JUMP(code, k, jt, jf) \
  ((struct sock_filter){ (unsigned short)(code), (jt), (jf), (k) })

/* Landlock 文件系统访问权限（内核 uapi 的复刻，避免依赖过新的头文件）。 */
#define LL_FS_EXECUTE (1ULL << 0)
#define LL_FS_WRITE_FILE (1ULL << 1)
#define LL_FS_READ_FILE (1ULL << 2)
#define LL_FS_READ_DIR (1ULL << 3)
#define LL_FS_REMOVE_DIR (1ULL << 4)
#define LL_FS_REMOVE_FILE (1ULL << 5)
#define LL_FS_MAKE_CHAR (1ULL << 6)
#define LL_FS_MAKE_DIR (1ULL << 7)
#define LL_FS_MAKE_REG (1ULL << 8)
#define LL_FS_MAKE_SOCK (1ULL << 9)
#define LL_FS_MAKE_FIFO (1ULL << 10)
#define LL_FS_MAKE_BLOCK (1ULL << 11)
#define LL_FS_MAKE_SYM (1ULL << 12)
#define LL_FS_REFER (1ULL << 13)
#define LL_FS_TRUNCATE (1ULL << 14)
#define LL_FS_IOCTL_DEV (1ULL << 15)

#define LL_NET_BIND_TCP (1ULL << 0)
#define LL_NET_CONNECT_TCP (1ULL << 1)

/* 交给 Landlock 管辖的写类权限；读取与执行不接管，因此保持与 macOS/Windows 档位一致。 */
#define LL_HANDLED_BASE                                                  \
  (LL_FS_WRITE_FILE | LL_FS_REMOVE_DIR | LL_FS_REMOVE_FILE |             \
   LL_FS_MAKE_CHAR | LL_FS_MAKE_DIR | LL_FS_MAKE_REG | LL_FS_MAKE_SOCK | \
   LL_FS_MAKE_FIFO | LL_FS_MAKE_BLOCK | LL_FS_MAKE_SYM)

/* 允许规则授予的写类权限：不允许创建设备节点（需要 CAP_MKNOD，普通用户也没有）。 */
#define LL_ALLOWED_BASE                                             \
  (LL_FS_WRITE_FILE | LL_FS_REMOVE_DIR | LL_FS_REMOVE_FILE |        \
   LL_FS_MAKE_DIR | LL_FS_MAKE_REG | LL_FS_MAKE_SOCK |              \
   LL_FS_MAKE_FIFO | LL_FS_MAKE_SYM)

struct ll_ruleset_attr {
  uint64_t handled_access_fs;
  uint64_t handled_access_net;
};

/* 与内核 struct landlock_path_beneath_attr 的布局一致（含尾部填充）。 */
struct ll_path_beneath_attr {
  uint64_t allowed_access;
  int32_t parent_fd;
  int32_t reserved;
};

#define STATUS_FD 3
#define EXIT_SETUP_FAILED 125
#define EXIT_NOT_EXECUTABLE 126
#define EXIT_NOT_FOUND 127

static void sanitize(char *out, size_t size, const char *in) {
  size_t j = 0;
  for (size_t i = 0; in[i] != '\0' && j + 2 < size; i++) {
    unsigned char c = (unsigned char)in[i];
    if (c == '"' || c == '\\') {
      out[j++] = '\\';
      out[j++] = (char)c;
    } else if (c < 0x20 || c == 0x7f) {
      static const char hex[] = "0123456789abcdef";
      if (j + 6 >= size) break;
      out[j++] = '\\';
      out[j++] = 'u';
      out[j++] = '0';
      out[j++] = '0';
      out[j++] = hex[(c >> 4) & 0xf];
      out[j++] = hex[c & 0xf];
    } else {
      out[j++] = (char)c;
    }
  }
  out[j] = '\0';
}

/* 尽力写满 fd：write 返回值必须检查（glibc 声明了 warn_unused_result），
 * 且管道可能 partial write、可能被信号打断。彻底失败时只能放弃。 */
static void write_all(int fd, const char *buf, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t written = write(fd, buf + off, len - off);
    if (written < 0) {
      if (errno == EINTR) continue;
      return;
    }
    if (written == 0) return;
    off += (size_t)written;
  }
}

/* 把错误写到 fd 3（状态管道）；写失败时退回 stderr。 */
static void report_error(const char *code, const char *message) {
  char safe[1024];
  char line[1200];
  sanitize(safe, sizeof(safe), message);
  int n = snprintf(line, sizeof(line), "{\"code\":\"%s\",\"message\":\"%s\"}\n", code, safe);
  if (n <= 0) return;
  if (write(STATUS_FD, line, (size_t)n) < 0) {
    write_all(STDERR_FILENO, "cairn-linux-sandbox: ", sizeof("cairn-linux-sandbox: ") - 1);
    write_all(STDERR_FILENO, message, strlen(message));
    write_all(STDERR_FILENO, "\n", 1);
  }
}

static int landlock_abi(void) {
  long version = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  return version > 0 ? (int)version : 0;
}

/* 子进程中安装一个“全部放行”的过滤器，验证 seccomp 是否可用。 */
static bool seccomp_available(void) {
  struct sock_filter allow_all[] = {
      SBPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {
      .len = (unsigned short)(sizeof(allow_all) / sizeof(allow_all[0])),
      .filter = allow_all,
  };
  pid_t pid = fork();
  if (pid < 0) return false;
  if (pid == 0) {
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) _exit(1);
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program) != 0) _exit(1);
    _exit(0);
  }
  int status = 0;
  if (waitpid(pid, &status, 0) < 0) return false;
  return WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

#define PROGRAM_SIZE 64

/* 追加一个简单的“命中即 EPERM”系统调用检查块（3 条指令）。 */
static bool emit_blocked_syscall(struct sock_filter *program, size_t *count, unsigned int nr) {
  if (*count + 3 > PROGRAM_SIZE) return false;
  program[(*count)++] =
      SBPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));
  program[(*count)++] = SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, nr, 0, 1);
  program[(*count)++] =
      SBPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA));
  return true;
}

static bool install_seccomp(const char *network, int abi) {
  struct sock_filter program[PROGRAM_SIZE];
  size_t count = 0;

  /* 只信任 x86_64 系统调用号；其他 ABI（含 x32/32 位进程）一律 EPERM，避免绕过过滤器。 */
  program[count++] =
      SBPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch));
  program[count++] =
      SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0);
  program[count++] =
      SBPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA));

  if (strcmp(network, "none") == 0) {
    /* socket(domain, ...) 只允许 AF_UNIX(1) 与 AF_NETLINK(16)；INET/INET6/PACKET 返回 EPERM。 */
    program[count++] =
        SBPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));
    program[count++] = SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 0, 5);
    program[count++] =
        SBPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0]));
    program[count++] = SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET, 2, 0);
    program[count++] = SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET6, 1, 0);
    program[count++] = SBPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_PACKET, 0, 1);
    program[count++] =
        SBPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA));
  }

  /* ABI 2 尚未提供 LANDLOCK_ACCESS_FS_TRUNCATE：拒绝截断路径，堵住写工作区外的捷径。 */
  if (abi < 3 && !emit_blocked_syscall(program, &count, __NR_truncate)) {
    report_error("sandbox.setup_failed", "seccomp filter overflow");
    return false;
  }

  /* 逃逸面：同用户 ptrace / 进程内存访问 / io_uring / bpf / perf / userfaultfd 等。 */
  static const unsigned int hardened[] = {
      __NR_ptrace,         /* 101 */
      310,                 /* process_vm_readv */
      311,                 /* process_vm_writev */
      298,                 /* perf_event_open */
      321,                 /* bpf */
      323,                 /* userfaultfd */
      304,                 /* open_by_handle_at */
      438,                 /* pidfd_getfd */
      425,                 /* io_uring_setup */
      426,                 /* io_uring_enter */
      427,                 /* io_uring_register */
  };
  for (size_t i = 0; i < sizeof(hardened) / sizeof(hardened[0]); i++) {
    if (!emit_blocked_syscall(program, &count, hardened[i])) {
      report_error("sandbox.setup_failed", "seccomp filter overflow");
      return false;
    }
  }

  program[count++] = SBPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);

  struct sock_fprog filter = {
      .len = (unsigned short)count,
      .filter = program,
  };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    report_error("sandbox.setup_failed", "cannot set no_new_privs");
    return false;
  }
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter) != 0) {
    report_error("sandbox.setup_failed", "cannot install seccomp filter");
    return false;
  }
  return true;
}

static bool add_path_rule(int ruleset_fd, const char *path, bool directory, uint64_t allowed) {
  int flags = O_PATH | O_CLOEXEC;
  if (directory) flags |= O_DIRECTORY | O_NOFOLLOW;
  int fd = open(path, flags);
  if (fd < 0) return false;
  struct ll_path_beneath_attr rule = {
      .allowed_access = allowed,
      .parent_fd = fd,
      .reserved = 0,
  };
  int rc = (int)syscall(SYS_landlock_add_rule, ruleset_fd, LANDLOCK_RULE_PATH_BENEATH, &rule, 0);
  /* add_rule 会引用 fd 对应的 inode；规则添加完成后即可关闭。 */
  close(fd);
  return rc == 0;
}

static void add_device_rule(int ruleset_fd, const char *path, uint64_t allowed) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) return; /* 设备可能不存在；不算安全项，跳过 */
  struct ll_path_beneath_attr rule = {
      .allowed_access = allowed,
      .parent_fd = fd,
      .reserved = 0,
  };
  (void)syscall(SYS_landlock_add_rule, ruleset_fd, LANDLOCK_RULE_PATH_BENEATH, &rule, 0);
  close(fd);
}

static uint64_t allowed_fs_access(int abi) {
  uint64_t allowed = LL_ALLOWED_BASE;
  if (abi >= 2) allowed |= LL_FS_REFER;
  if (abi >= 3) allowed |= LL_FS_TRUNCATE;
  return allowed;
}

static uint64_t handled_fs_access(int abi) {
  uint64_t handled = LL_HANDLED_BASE;
  if (abi >= 2) handled |= LL_FS_REFER;
  if (abi >= 3) handled |= LL_FS_TRUNCATE;
  if (abi >= 5) handled |= LL_FS_IOCTL_DEV;
  return handled;
}

static bool apply_landlock(const char *network, char **writable, size_t writable_count, int abi) {
  bool deny_network = strcmp(network, "none") == 0;
  struct ll_ruleset_attr attr = {
      .handled_access_fs = handled_fs_access(abi),
      .handled_access_net =
          deny_network && abi >= 4 ? (LL_NET_BIND_TCP | LL_NET_CONNECT_TCP) : 0,
  };
  long fd = syscall(SYS_landlock_create_ruleset, &attr, sizeof(attr), 0);
  if (fd < 0) {
    report_error("sandbox.setup_failed", "cannot create Landlock ruleset");
    return false;
  }
  int ruleset_fd = (int)fd;
  uint64_t allowed = allowed_fs_access(abi);

  for (size_t i = 0; i < writable_count; i++) {
    if (!add_path_rule(ruleset_fd, writable[i], true, allowed)) {
      char message[512];
      snprintf(message, sizeof(message), "cannot allow writes to %s", writable[i]);
      report_error("sandbox.setup_failed", message);
      close(ruleset_fd);
      return false;
    }
  }

  /* 标准设备：允许写；只有无副作用的设备才允许 ioctl（避免在 tty 上使用 TIOCSTI）。 */
  uint64_t devices = LL_FS_WRITE_FILE;
  if (abi >= 3) devices |= LL_FS_TRUNCATE;
  static const char *const devices_no_ioctl[] = {"/dev/tty"};
  static const char *const devices_safe_ioctl[] = {"/dev/null", "/dev/zero", "/dev/full"};
  for (size_t i = 0; i < sizeof(devices_safe_ioctl) / sizeof(devices_safe_ioctl[0]); i++) {
    add_device_rule(ruleset_fd, devices_safe_ioctl[i],
                    abi >= 5 ? devices | LL_FS_IOCTL_DEV : devices);
  }
  for (size_t i = 0; i < sizeof(devices_no_ioctl) / sizeof(devices_no_ioctl[0]); i++) {
    add_device_rule(ruleset_fd, devices_no_ioctl[i], devices);
  }

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    report_error("sandbox.setup_failed", "cannot set no_new_privs");
    close(ruleset_fd);
    return false;
  }
  if (syscall(SYS_landlock_restrict_self, ruleset_fd, 0) != 0) {
    report_error("sandbox.setup_failed", "cannot restrict process with Landlock");
    close(ruleset_fd);
    return false;
  }
  close(ruleset_fd);
  return true;
}

static int run_command(int argc, char **argv) {
  const char *profile = NULL;
  const char *network = NULL;
  char *writable[16];
  size_t writable_count = 0;
  int index = 1;

  while (index < argc) {
    const char *arg = argv[index];
    if (strcmp(arg, "--") == 0) {
      index++;
      break;
    }
    if (strcmp(arg, "--profile") == 0 && index + 1 < argc) {
      profile = argv[++index];
    } else if (strcmp(arg, "--network") == 0 && index + 1 < argc) {
      network = argv[++index];
    } else if (strcmp(arg, "--allow-write") == 0 && index + 1 < argc) {
      if (writable_count >= sizeof(writable) / sizeof(writable[0])) {
        report_error("sandbox.setup_failed", "too many writable paths");
        return EXIT_SETUP_FAILED;
      }
      writable[writable_count++] = argv[++index];
    } else {
      report_error("sandbox.setup_failed", "unknown argument");
      return EXIT_SETUP_FAILED;
    }
    index++;
  }

  if (!profile || (strcmp(profile, "read-only") != 0 && strcmp(profile, "workspace-write") != 0)) {
    report_error("sandbox.setup_failed", "missing or invalid --profile");
    return EXIT_SETUP_FAILED;
  }
  if (!network || (strcmp(network, "none") != 0 && strcmp(network, "internet") != 0)) {
    report_error("sandbox.network_private_unavailable", "unsupported --network mode");
    return EXIT_SETUP_FAILED;
  }
  if (index >= argc) {
    report_error("sandbox.setup_failed", "missing command after --");
    return EXIT_SETUP_FAILED;
  }
  if (writable_count == 0) {
    report_error("sandbox.setup_failed", "at least one --allow-write path is required");
    return EXIT_SETUP_FAILED;
  }

  int abi = landlock_abi();
  if (abi < 2) {
    report_error("sandbox.landlock_abi_too_old",
                 abi < 1 ? "Landlock is not available on this kernel"
                         : "Landlock ABI 2 (Linux 5.19) or newer is required");
    return EXIT_SETUP_FAILED;
  }

  if (!apply_landlock(network, writable, writable_count, abi)) return EXIT_SETUP_FAILED;
  if (!install_seccomp(network, abi)) return EXIT_SETUP_FAILED;

  /* fd 3 只用于启动错误，exec 前关闭。 */
  (void)fcntl(STATUS_FD, F_SETFD, FD_CLOEXEC);

  execvp(argv[index], &argv[index]);
  int error = errno;
  char message[256];
  snprintf(message, sizeof(message), "cannot execute command: %s", strerror(error));
  report_error("sandbox.spawn_failed", message);
  return error == ENOENT ? EXIT_NOT_FOUND : EXIT_NOT_EXECUTABLE;
}

int main(int argc, char **argv) {
  if (argc >= 2 && strcmp(argv[1], "--probe") == 0) {
    int abi = landlock_abi();
    bool seccomp = seccomp_available();
    printf("{\"landlockAbi\":%d,\"seccomp\":%s}\n", abi, seccomp ? "true" : "false");
    fflush(stdout);
    return 0;
  }
  return run_command(argc, argv);
}
