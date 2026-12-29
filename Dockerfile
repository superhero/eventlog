FROM node:24.22.2-alpine AS ajv
WORKDIR /ajv
COPY package.json package-lock.json ./
RUN npm ci
COPY build.js ./
COPY src ./src
COPY sql ./sql
COPY lineage ./lineage
# The settings (RFC 0058): the schema, the defaults and the values that make all resolved on the
# host, with no secret and no process key. The variables of the host thus apply to the image
# too, and no config file of an environment enters the build context.
COPY config.schema.json config.default.json ./
COPY build/config.build.json ./config.build.json
RUN EVENTLOG_ENV=build npm run build

# plv8 3.2.4 matches RDS for PostgreSQL 18. Built on bookworm: its V8 build fails on
# trixie's GCC 14 until plv8 3.2.5.
# The headers must match the 18.6 runtime, as for pg_cron below.
FROM postgres:18.6-bookworm AS plv8
ARG TARGETARCH
ADD https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-18/postgresql-server-dev-18_18.6-1.pgdg12+2_${TARGETARCH}.deb \
  /tmp/plv8-packages/
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential binutils ca-certificates clang cmake git libstdc++-12-dev libtinfo5 \
    pkg-config python3 /tmp/plv8-packages/*.deb \
  && rm -rf /var/lib/apt/lists/* /tmp/plv8-packages
RUN git clone --branch v3.2.4 --depth 1 --recurse-submodules --shallow-submodules \
    https://github.com/plv8/plv8 /plv8
WORKDIR /plv8
# Compiler jobs default to half the builder's CPUs. Leave PLV8_BUILD_JOBS unset so the
# cache key is the same on every machine; set it only where nproc overstates the limit.
ARG PLV8_BUILD_JOBS=
RUN build_jobs="${PLV8_BUILD_JOBS:-$(( $(nproc) / 2 ))}"; [ "$build_jobs" -ge 1 ] || build_jobs=1; \
  make NUMPROC="$build_jobs" && make install && strip /usr/lib/postgresql/18/lib/plv8-3.2.4.so
# Our correction of plv8 (ADR A02): it releases the context handle of each call at the end of the
# transaction. Without it, a session keeps about 32 bytes for each call (RFC 0072). A step of its
# own, so a change of the correction does not build V8 again. Remove it when a release has it.
COPY patches/plv8-context-handle.patch /tmp/
RUN git apply /tmp/plv8-context-handle.patch \
  && make && make install && strip /usr/lib/postgresql/18/lib/plv8-3.2.4.so

# pg_cron 1.6.7 matches RDS for PostgreSQL 18. The pgdg pool has only 1.6.8 (ADR A12).
# The headers must match the 18.6 runtime: the newest headers call symbols that 18.6 lacks.
FROM postgres:18.6-bookworm AS pg_cron
ARG TARGETARCH
ADD https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-18/postgresql-server-dev-18_18.6-1.pgdg12+2_${TARGETARCH}.deb \
  /tmp/pg-cron-packages/
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates git /tmp/pg-cron-packages/*.deb \
  && rm -rf /var/lib/apt/lists/* /tmp/pg-cron-packages
RUN git clone --branch v1.6.7 --depth 1 https://github.com/citusdata/pg_cron /pg_cron
WORKDIR /pg_cron
RUN make && make install && strip /usr/lib/postgresql/18/lib/pg_cron.so

FROM postgres:18.6-bookworm AS runtime
COPY --from=plv8 /usr/lib/postgresql/18/lib/plv8-3.2.4.so /usr/lib/postgresql/18/lib/
COPY --from=plv8 /usr/share/postgresql/18/extension/plv8* /usr/share/postgresql/18/extension/
COPY --from=pg_cron /usr/lib/postgresql/18/lib/pg_cron.so /usr/lib/postgresql/18/lib/
COPY --from=pg_cron /usr/share/postgresql/18/extension/pg_cron* /usr/share/postgresql/18/extension/
COPY sql/ /docker-entrypoint-initdb.d/
COPY --from=ajv /ajv/build/ajv.sql /docker-entrypoint-initdb.d/2-ajv.sql
COPY --from=ajv /ajv/build/avro.sql /docker-entrypoint-initdb.d/2-avro.sql
COPY --from=ajv /ajv/build/init/9-lineage.sql /docker-entrypoint-initdb.d/9-lineage.sql
COPY --from=ajv /ajv/build/init/1-settings.sql /docker-entrypoint-initdb.d/1-settings.sql
# The server parameters come from the settings (build.js, RFC 0058): the preloaded
# pg_stat_statements and pg_cron, the database of pg_cron (pg.database), and at most
# pg.cron_max_running_jobs jobs at once, within max_worker_processes (SOP 0008). On RDS the
# parameter group sets the same values.
COPY --from=ajv /ajv/build/postgresql.conf /tmp/eventlog-postgresql.conf
RUN cat /tmp/eventlog-postgresql.conf >> /usr/share/postgresql/postgresql.conf.sample \
  && rm /tmp/eventlog-postgresql.conf

# QA dependencies never enter the default production target.
# The pgdg index lists only the newest builds, and those need a newer PostgreSQL than the
# runtime. These builds match 18.6. The pool keeps only the latest rebuild of a version, so the
# pins come from the archive, which keeps each build. Remove the pins when the runtime moves to 18.7, which
# needs a postgres image and an RDS release first.
FROM runtime AS qa
ARG TARGETARCH
ADD https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/pgtap/postgresql-18-pgtap_1.3.4-1.pgdg12+1_all.deb \
  https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/plpgsql-check/postgresql-18-plpgsql-check_2.10.16-1.pgdg12+1_${TARGETARCH}.deb \
  /tmp/qa-packages/
RUN apt-mark hold postgresql-18 postgresql-client-18 \
  && apt-get update \
  && apt-get install -y --no-install-recommends \
    /tmp/qa-packages/*.deb libtap-parser-sourcehandler-pgtap-perl \
  && rm -rf /var/lib/apt/lists/* /tmp/qa-packages /docker-entrypoint-initdb.d/*

FROM runtime AS production
