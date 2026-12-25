#include "../src-tauri/native/capture_geometry.h"
#include <assert.h>
#include <stdint.h>

// Draw synthetic monitor tiles using the same coordinate transform as the
// ScreenCaptureKit path, then inspect the actual top-down RGBA byte order.
static void draw(CGContextRef canvas, CGRect desktop, CGRect display, uint8_t red) {
    BShotDisplaySlice tile;
    assert(bshot_display_slice(desktop, display, 2, &tile));
    // Model a ScreenCaptureKit image, with different colors on its top and
    // bottom rows so that a second flip cannot pass a solid-color tile test.
    uint8_t rows[2][4] = {{red, 0, 255 - red, 255}, {red, 255, 255 - red, 255}};
    CGDataProviderRef source = CGDataProviderCreateWithData(NULL, rows, sizeof rows, NULL);
    CGImageRef image = CGImageCreate(1, 2, 8, 32, 4, CGBitmapContextGetColorSpace(canvas),
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big, source, NULL, false, kCGRenderingIntentDefault);
    assert(image);
    CGContextSetInterpolationQuality(canvas, kCGInterpolationNone);
    CGContextDrawImage(canvas, bshot_bottom_origin(tile.pixels, CGBitmapContextGetHeight(canvas)), image);
    CGImageRelease(image);
    CGDataProviderRelease(source);
}

int main(void) {
    CGRect desktop = CGRectMake(-1, -2, 3, 4);
    uint8_t pixels[8][6][4] = {0};
    CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef canvas = CGBitmapContextCreate(pixels, 6, 8, 8, 24, color,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    assert(canvas);
    draw(canvas, desktop, CGRectMake(-1, -2, 3, 2), 255);
    draw(canvas, desktop, CGRectMake(0, 0, 2, 2), 0);
    CGContextRelease(canvas);
    CGColorSpaceRelease(color);
    assert(pixels[0][0][0] == 255 && pixels[3][5][0] == 255);
    assert(pixels[0][0][1] == 0 && pixels[3][5][1] == 255);
    assert(pixels[4][0][3] == 0 && pixels[7][1][3] == 0);
    assert(pixels[4][2][2] == 255 && pixels[7][5][2] == 255);
    assert(pixels[4][2][1] == 0 && pixels[7][5][1] == 255);

    BShotDisplaySlice tile;
    CGRect region = CGRectMake(-20.5, -10, 60.5, 50);
    assert(bshot_display_slice(region, CGRectMake(-1440, -100, 1440, 900), 2, &tile));
    assert(CGRectEqualToRect(tile.source, CGRectMake(1419.5, 90, 20.5, 50)));
    assert(CGRectEqualToRect(tile.pixels, CGRectMake(0, 0, 41, 100)));
    assert(bshot_display_slice(region, CGRectMake(0, 0, 1920, 1080), 2, &tile));
    assert(CGRectEqualToRect(tile.source, CGRectMake(0, 0, 40, 40)));
    assert(CGRectEqualToRect(tile.pixels, CGRectMake(41, 20, 80, 80)));
    assert(!bshot_display_slice(region, CGRectMake(40, 0, 1920, 1080), 1, &tile));
    assert(CGRectEqualToRect(bshot_bottom_origin(CGRectMake(-200, -900, 100, 50), 1080),
                             CGRectMake(-200, 1930, 100, 50)));
}
