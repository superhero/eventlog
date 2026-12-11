# The admin portal (RFC 0051): the server part, bundled with the SDK and pg, and the static
# files of the browser part. make portal builds build/portal/ first. The image holds no login
# and no password: the EVENTLOG_PG_* and EVENTLOG_PORTAL_* variables name the database and the
# port when it starts (RFC 0058).
FROM node:24.22.2-alpine
WORKDIR /portal
COPY --chown=root:root build/portal/ ./
ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "server.js"]
