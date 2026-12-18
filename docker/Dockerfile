FROM node:22-bookworm

ENV LANG C.UTF-8
ENV LANGUAGE C.UTF-8

RUN apt-get -o Acquire::Retries=3 update --error-on=any && apt-get install -y --no-install-recommends \
    ca-certificates openssl telnet curl wget default-mysql-client \
    gnupg iputils-ping vim tcpdump net-tools binutils procps tree \
    libssl-dev zlib1g-dev tzdata locales busybox \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /etc/localtime
# /etc/localtime will block container mount /etc/localtime from host

RUN mkdir -p /tars-web
COPY docker/entrypoint.sh /bin/entrypoint.sh
COPY . /tars-web
RUN cd /tars-web && rm -rf .git && npm install -g pm2 && npm install
RUN chmod +x /bin/entrypoint.sh
CMD ["/bin/entrypoint.sh"]
