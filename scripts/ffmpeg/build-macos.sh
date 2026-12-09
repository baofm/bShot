#!/usr/bin/env bash
set -euo pipefail

build_root=$1
jobs=$2
architecture=$3
prefix="$build_root/prefix"
sources="$build_root/src"
export MACOSX_DEPLOYMENT_TARGET=14.0
export PATH="$prefix/bin:$PATH"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
# This locally bootstrapped pkgconf treats its own prefix as a system path.
export PKG_CONFIG_ALLOW_SYSTEM_CFLAGS=1
export PKG_CONFIG_ALLOW_SYSTEM_LIBS=1
export CFLAGS='-O2 -mmacosx-version-min=14.0'
export LDFLAGS='-Wl,-dead_strip -mmacosx-version-min=14.0'
mkdir -p "$prefix"

cd "$sources/pkgconf"
./configure --prefix="$prefix" --disable-shared --enable-static --disable-dependency-tracking
make -j"$jobs"
make install
ln -sf pkgconf "$prefix/bin/pkg-config"

if [ "$architecture" = x64 ]; then
    cd "$sources/nasm"
    ./configure --prefix="$prefix"
    make -j"$jobs"
    make install
fi

cd "$sources/x264"
./configure --prefix="$prefix" --enable-static --disable-cli --disable-opencl \
    --bit-depth=8 --chroma-format=420 --extra-cflags="$CFLAGS" --extra-ldflags="$LDFLAGS"
make -j"$jobs"
make install-lib-static

cd "$sources/libwebp"
./configure --prefix="$prefix" --disable-shared --enable-static \
    --disable-dependency-tracking --disable-sdl --disable-gl --disable-png \
    --disable-jpeg --disable-tiff --disable-gif --enable-libwebpmux --disable-libwebpdemux
make -j"$jobs"
make install

cd "$sources/ffmpeg"
./configure \
    --prefix="$prefix" --target-os=darwin --cc=clang --cxx=clang++ \
    --pkg-config="$prefix/bin/pkg-config" --pkg-config-flags=--static \
    --disable-everything --disable-autodetect --disable-network --disable-avdevice \
    --disable-doc --disable-debug --disable-ffplay --disable-ffprobe \
    --disable-shared --enable-static --enable-gpl --enable-version3 \
    --enable-libx264 --enable-libwebp --enable-swscale --enable-swresample \
    --enable-encoder=libx264,aac,gif,libwebp_anim \
    --enable-decoder=rawvideo,mjpeg,pcm_f32le \
    --enable-demuxer=rawvideo,image2pipe,pcm_f32le \
    --enable-muxer=mp4,gif,webp --enable-protocol=file,pipe --enable-parser=mjpeg \
    --enable-filter=buffer,buffersink,abuffer,abuffersink,scale,pad,format,split,palettegen,paletteuse,atrim,asetpts,atempo,apad,aresample,aformat,anull,null \
    --extra-cflags="$CFLAGS" --extra-ldflags="$LDFLAGS" --extra-version=bshot-minimal-1
make -j"$jobs"
strip -S ffmpeg
codesign --force --sign - ffmpeg
