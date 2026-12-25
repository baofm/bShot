#pragma once
#include <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdbool.h>

// ScreenCaptureKit uses display-local points. The RGBA frame and selection
// coordinates use pixels relative to the top left of the requested desktop.
typedef struct {
    CGRect source;
    CGRect pixels;
} BShotDisplaySlice;

static inline bool bshot_display_slice(CGRect desktop, CGRect display, double scale, BShotDisplaySlice *slice) {
    CGRect part = CGRectIntersection(desktop, display);
    if (CGRectIsNull(part) || CGRectIsEmpty(part)) return false;
    slice->source = CGRectOffset(part, -display.origin.x, -display.origin.y);
    double left = round((CGRectGetMinX(part) - desktop.origin.x) * scale);
    double top = round((CGRectGetMinY(part) - desktop.origin.y) * scale);
    double right = round((CGRectGetMaxX(part) - desktop.origin.x) * scale);
    double bottom = round((CGRectGetMaxY(part) - desktop.origin.y) * scale);
    slice->pixels = CGRectMake(left, top, right - left, bottom - top);
    return !CGRectIsEmpty(slice->pixels);
}

// Both AppKit and a default bitmap context have their origin at the bottom.
// Convert the rectangle only, retaining the original order of image rows.
static inline CGRect bshot_bottom_origin(CGRect rect, double height) {
    rect.origin.y = height - CGRectGetMaxY(rect);
    return rect;
}
