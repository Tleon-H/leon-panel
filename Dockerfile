# build frontend
FROM --platform=$BUILDPLATFORM node:22-alpine AS web_image

# 华为源
# RUN npm config set registry https://repo.huaweicloud.com/repository/npm/

RUN npm install pnpm@8.15.9 -g

WORKDIR /build

COPY ./package.json /build

COPY ./pnpm-lock.yaml /build

RUN pnpm install --frozen-lockfile

COPY . /build

RUN pnpm run build

# build backend
FROM golang:1.27-alpine3.24 AS server_image

WORKDIR /build

# 中国国内源
# RUN sed -i "s@dl-cdn.alpinelinux.org@mirrors.aliyun.com@g" /etc/apk/repositories \
#     && go env -w GOPROXY=https://goproxy.cn,direct

RUN apk add --no-cache gcc musl-dev

COPY ./service/go.mod ./service/go.sum ./
RUN go mod download

COPY ./service .

RUN for f in bindata.go assets/bindata.go; do \
        if [ -f "$f" ]; then \
            line1="$(sed -n '1p' "$f" | tr -d '\r')"; \
            line2="$(sed -n '2p' "$f" | tr -d '\r')"; \
            if printf '%s\n' "$line1" | grep -Eq '^// Code generated for package [A-Za-z_][A-Za-z0-9_]* by go-bindata DO NOT EDIT\. \(@generated\)$' \
                && [ "$line2" = "// sources:" ]; then \
                rm -f "$f"; \
            fi; \
        fi; \
    done \
    && CGO_ENABLED=1 go build -o leon-panel --ldflags="-X leon-panel/global.RUNCODE=release -X leon-panel/global.ISDOCKER=docker" main.go



# run_image
FROM alpine:3.24

WORKDIR /app

COPY --from=web_image /build/dist /app/web

COPY --from=server_image /build/leon-panel /app/leon-panel

# 中国国内源
# RUN sed -i "s@dl-cdn.alpinelinux.org@mirrors.aliyun.com@g" /etc/apk/repositories

EXPOSE 3002

RUN apk add --no-cache bash ca-certificates su-exec tzdata \
    && chmod +x ./leon-panel \
    && ./leon-panel -config

CMD ./leon-panel
