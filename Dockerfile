# syntax=docker/dockerfile:1

# ── Stage 1: build the React SPA ──────────────────────────────────────────────
FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS web
RUN apk add --no-cache git
WORKDIR /web
# Install deps first for layer caching. --legacy-peer-deps per web/ README
# (openapi-typescript declares TS ^5 while the scaffold uses TS 6). --no-audit: npm ci's built-in audit cost ~30 s
# (1.24 G3, measured in build-times.md WHY 3); CI audits in its own steps.
COPY web/package.json web/package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund
COPY web/ ./
# `npm run build` type-checks the tests too (`tsc -b`), and the SPA's hashtag and mention parser tests read the server's case tables
# (one table, two parsers): place them where `src/utils/hashtags.test.ts` and `mentions.test.ts` resolve them (`/web/../server/...`).
COPY server/src/test/resources/hashtag-cases.json /server/src/test/resources/hashtag-cases.json
COPY server/src/test/resources/mention-cases.json /server/src/test/resources/mention-cases.json
# .git is copied last so a new commit only busts the build layer, and the version
# stamp is computed explicitly here: the vite config's `git status` dirty check
# would always be a false positive in this stage (the worktree is just web/).
COPY .git .git
# schema.ts is committed, so `vite build` needs no running server / gen:api.
RUN GIT_SHA=$(git rev-parse --short HEAD) \
    GIT_COMMIT_TIME=$(git log -1 --format=%cI) \
    npm run build

# ── Stage 2: build the server distribution ────────────────────────────────────
FROM eclipse-temurin:21.0.13.1_2-jdk-noble@sha256:43151467884a80872f6b3683c08969a8d07188ce3d0c357da52bb7e931c350c1 AS server
WORKDIR /src
# Copy build scripts + wrapper first so the Gradle distribution download caches.
COPY gradlew settings.gradle.kts build.gradle.kts gradle.properties gradle.lockfile settings-gradle.lockfile buildscript-gradle.lockfile ./
COPY gradle/ gradle/
# gradle-retry.sh re-runs a Gradle command only when it failed on a transient network miss (Maven Central / plugin portal 404 or 5xx,
# the distribution download); strict locking and dependency verification stay on (1.0.0 checkup C-GATE-1, ci.md "Transient resolution failures").
COPY scripts/gradle-retry.sh /usr/local/bin/gradle-retry
RUN gradle-retry ./gradlew --version --no-daemon
# Module build files, then sources.
COPY core/build.gradle.kts core/gradle.lockfile core/buildscript-gradle.lockfile core/
COPY server/build.gradle.kts server/test-execution.gradle.kts server/gradle.lockfile server/buildscript-gradle.lockfile server/
COPY core/src/ core/src/
COPY server/src/ server/src/
# installDist keeps every dependency as its own JAR, so Flyway's ServiceLoader
# plugin discovery works exactly as under `:server:run` (a fat JAR collapses the
# duplicate META-INF/services descriptors and breaks Flyway at startup).
RUN gradle-retry ./gradlew :server:installDist --no-daemon

# ── Stage 3: runtime ──────────────────────────────────────────────────────────
# Same major as the toolchain (jvmToolchain(21)) and the test JVM — what is tested is what runs.
FROM eclipse-temurin:21.0.13.1_2-jre-noble@sha256:d8c4be3c3bfbb003cf84ce7ad32dd73533cee8f21bd8a0a1f9a38eaddcdfd443 AS runtime
# The reviewed Temurin index still ships older Noble revisions of these packages.
# Upgrade them from Ubuntu's signed repositories and enforce the security floors; exact
# revision pins would stop clean rebuilds when Ubuntu supersedes them in the live index.
# Error-Mode=any: an index that cannot be fetched fails HERE with the real cause (by default apt only warns, and the
# build then failed at a floor below as a version mismatch against the base image's stale index - CI, 2026-11-11).
RUN apt-get -o APT::Update::Error-Mode=any update && apt-get install -y --no-install-recommends --only-upgrade \
      libexpat1 libsqlite3-0 perl-base libssl3t64 libbrotli1 apt libapt-pkg6.0t64 libc-bin libc6 locales login passwd \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' apt)" ge 2.8.4ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libapt-pkg6.0t64)" ge 2.8.4ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libexpat1)" ge 2.6.1-2ubuntu0.5 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libsqlite3-0)" ge 3.45.1-1ubuntu2.8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-base)" ge 5.38.2-3.2ubuntu0.6 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge 3.0.13-0ubuntu3.16 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libbrotli1)" ge 1.1.0-2ubuntu0.1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge 2.39-0ubuntu8.13 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge 2.39-0ubuntu8.13 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' locales)" ge 2.39-0ubuntu8.13 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login)" ge 1:4.13+dfsg1-4ubuntu3.4 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge 1:4.13+dfsg1-4ubuntu3.4 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /src/server/build/install/server/ ./
COPY --from=web /web/dist web
ENV WEB_STATIC_DIR=/app/web
# The shipped image runs in production mode: the JWT-secret and seed-password fail-closed
# checks are active, and HSTS + HTTPS redirect are on. Local demos (docker-compose.yaml)
# explicitly override this back to true.
ENV KTOR_DEVELOPMENT=false
# No outbound email unless the deployment opts in: a real deployment sets
# MAIL_TRANSPORT=smtp with real SMTP_* settings (production mode refuses `log`).
ENV MAIL_TRANSPORT=disabled
# glibc gives every thread a malloc arena (up to 8 x cores); two are plenty for a process that is I/O- and heap-bound, and
# fewer arenas fragment less (measured in the donor project; with the baked JVM flags in server/build.gradle.kts).
ENV MALLOC_ARENA_MAX=2
# Run as an unprivileged fixed uid; the k8s pod pins runAsUser to this id, and nothing under
# /app is written at runtime (logs go to stdout).
RUN groupadd --system --gid 10001 adder \
    && useradd --system --uid 10001 --gid adder --home-dir /app --shell /usr/sbin/nologin adder \
    && chown -R adder:adder /app
# AppCDS (ported from the donor project; measurements to be re-baselined, .claude/docs/build-times.md): a class-data-sharing archive of the JDK + app + library classes, dumped from the committed class
# list (server/cds/classlist.txt, regenerated from a real run by scripts/cds-classlist.mjs). It moves the class metadata and
# symbols (NMT-committed Metadata + Class + Symbol 95 -> 8 MB) per JVM out of anon memory into a read-only, file-backed mapping (donor-project measurement: peak -27..-30 MiB anon, idle -6, boot
# 0.86 -> 0.42 s) for +107 MB on disk. The JVM validates the archive against the exact classpath (path, size, mtime), so it is dumped
# against the final jars at their final paths: after the COPYs and after the chown (a chown later would copy the archive into a
# second layer). -XX:+UseG1GC applies to the dump only: archived heap objects are written by G1 alone and load fine under the
# runtime's SerialGC. The dump does not start the app (no database needed, ~5 s); the build fails if no archive comes out. The JVM's
# log goes to a file and only the class counts are printed (cosmetic, never fatal), so a stale class list shows up as a falling count.
# CI proves the archive is actually mapped: scripts/check-cds-archive.sh (`images` job).
RUN --mount=type=bind,source=server/cds/classlist.txt,target=/tmp/classlist.txt \
    mkdir cds \
    && JAVA_OPTS="-XX:-UseSerialGC -XX:+UseG1GC -Xshare:dump -XX:SharedClassListFile=/tmp/classlist.txt -XX:SharedArchiveFile=/app/cds/adder.jsa -Xlog:disable -Xlog:cds=info:file=/tmp/cds-dump.log" ./bin/server \
    && test -s cds/adder.jsa \
    && (grep -E 'Number of classes|(boot|app|platform) +=' /tmp/cds-dump.log || true) \
    && rm -f /tmp/cds-dump.log
# Every run of the launcher (bin/server: compose, k8s, `docker run`) uses the archive. The Gradle launcher appends $SERVER_OPTS last on its
# `java` line (nothing in this repo sets it, JAVA_OPTS stays the operators' knob; `SERVER_OPTS=` switches the archive off). A mismatch
# (other JVM, a changed jar, other pointer flags) never fails a start: the JVM warns or stays silent and runs without the archive
# (see above). Deliberately not in `applicationDefaultJvmArgs`: a missing archive file switches CDS off altogether, which would slow every
# `:server:run`; and not JDK_JAVA_OPTIONS, which prints a NOTE on every `java` start and makes an ad-hoc `java -version` warn about the
# classpath. Nothing is written to the archive at run time, so the pods' read-only root filesystem needs no extra volume.
ENV SERVER_OPTS="-XX:SharedArchiveFile=/app/cds/adder.jsa"
# The build identity the telemetry sampler records beside each process (`ops.telemetry_processes.build_version`/`build_commit`,
# observability.md "Telemetry"). Empty by default (a plain `docker build` or `docker compose up --build` leaves them unset and the
# columns null); pass `--build-arg ADDER_BUILD_VERSION=... --build-arg ADDER_BUILD_COMMIT=...` to stamp them. Declared LAST in the stage
# on purpose: an ARG value change only invalidates the layers after it, never the CDS archive above.
ARG ADDER_BUILD_VERSION=""
ARG ADDER_BUILD_COMMIT=""
ENV ADDER_BUILD_VERSION=$ADDER_BUILD_VERSION \
    ADDER_BUILD_COMMIT=$ADDER_BUILD_COMMIT
USER 10001
EXPOSE 8087
# /api/v1/health is the liveness probe (process up); /api/v1/ready adds the database round trip.
# In production mode (the image default, KTOR_DEVELOPMENT=false above) a plain-HTTP request gets
# a 301 to https://..., which curl -f treats as success — the check would prove nothing but that
# the redirect itself answers. X-Forwarded-Proto: https marks the request already-secure, the same
# header every k8s probe sends (k8s/app-deployment.yaml), so curl gets a real 200 instead of a
# redirect it can't distinguish from success. Ktor only trusts this header when HTTP_BEHIND_PROXY
# is also set (plugins/Http.kt's XForwardedHeaders); every deployment that ships this image in
# production mode (k8s) also sets it, so the header makes the check meaningful there. A
# hypothetical production-mode-without-a-proxy run (not one this repo's manifests produce) would
# still see the 301-as-success gap — there is no request path that is both meaningful in that
# combination and still exercises the liveness endpoint over plain HTTP. (Kubernetes ignores this
# instruction; its probes are the Deployment's own.)
HEALTHCHECK --interval=15s --timeout=3s --start-period=45s --retries=3 \
    CMD curl -fsS -H 'X-Forwarded-Proto: https' http://127.0.0.1:8087/api/v1/health >/dev/null || exit 1
ENTRYPOINT ["/app/bin/server"]
