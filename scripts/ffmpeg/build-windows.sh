#!/usr/bin/env bash
set -euo pipefail

build_root=$1
jobs=$2
prefix="$build_root/prefix"
sources="$build_root/src"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
mkdir -p "$prefix" "$build_root/build"

# In-tree x264 builds avoid symlinks, which need extra privileges on Windows.
cd "$sources/x264"
bash ./configure \
    --prefix="$prefix" --host=x86_64-w64-mingw32 \
    --enable-static --disable-cli --disable-opencl \
    --bit-depth=8 --chroma-format=420 \
    --extra-cflags='-O2 -ffunction-sections -fdata-sections' \
    --extra-ldflags='-static -Wl,--gc-sections'
make -j"$jobs"
make install-lib-static

cmake -S "$sources/libwebp" -B "$build_root/build/libwebp" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" \
    -DCMAKE_C_FLAGS_RELEASE='-O2 -DNDEBUG -ffunction-sections -fdata-sections' \
    -DBUILD_SHARED_LIBS=OFF -DWEBP_LINK_STATIC=ON \
    -DWEBP_BUILD_ANIM_UTILS=OFF -DWEBP_BUILD_CWEBP=OFF \
    -DWEBP_BUILD_DWEBP=OFF -DWEBP_BUILD_GIF2WEBP=OFF \
    -DWEBP_BUILD_IMG2WEBP=OFF -DWEBP_BUILD_VWEBP=OFF \
    -DWEBP_BUILD_WEBPINFO=OFF -DWEBP_BUILD_WEBPMUX=OFF \
    -DWEBP_BUILD_EXTRAS=OFF -DWEBP_BUILD_LIBWEBPMUX=ON
cmake --build "$build_root/build/libwebp" --parallel "$jobs"
cmake --install "$build_root/build/libwebp"

cd "$sources/ffmpeg"
bash ./configure \
    --prefix="$prefix" --target-os=mingw32 --arch=x86_64 \
    --cc=gcc --cxx=g++ --pkg-config=pkg-config --pkg-config-flags=--static \
    --disable-everything --disable-autodetect --disable-network --disable-avdevice \
    --disable-doc --disable-debug --disable-ffplay --disable-ffprobe \
    --disable-shared --enable-static --enable-gpl --enable-version3 \
    --enable-libx264 --enable-libwebp --enable-swscale --enable-swresample \
    --enable-encoder=libx264,aac,gif,libwebp_anim \
    --enable-decoder=rawvideo,mjpeg,pcm_f32le \
    --enable-demuxer=rawvideo,image2pipe,pcm_f32le \
    --enable-muxer=mp4,gif,webp --enable-protocol=file,pipe --enable-parser=mjpeg \
    --enable-filter=buffer,buffersink,abuffer,abuffersink,scale,pad,format,split,palettegen,paletteuse,atrim,asetpts,atempo,apad,aresample,aformat,anull,null \
    --extra-cflags='-O2 -ffunction-sections -fdata-sections' \
    --extra-ldflags='-static -Wl,--gc-sections,--no-insert-timestamp' \
    --extra-version=bshot-minimal-1
# Avoid GNU Make's quiet-command prefix handling differences on Windows.
make V=1 -j"$jobs"
