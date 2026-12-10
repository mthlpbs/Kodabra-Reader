#pragma once

#include <windows.h>
#include <cstdint>
#include <optional>
#include <string_view>
#include <vector>

namespace kodabra_thumb {

enum class FormatKind {
  Pdf,
  Epub,
  Cbz,
  Mobi,
  Fb2,
  Cbr,
  Md,
};

std::optional<FormatKind> FormatFromExtension(std::string_view ext);
std::optional<FormatKind> DetectFormat(const uint8_t* bytes, size_t len, std::string_view hint_ext);

bool ExtractEpubCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img);
bool ExtractCbzCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img);
bool RenderPdfPage1(const uint8_t* bytes, size_t len, uint32_t max_size, std::vector<uint8_t>& out_png);

bool RenderThumbnailHBitmap(const uint8_t* bytes, size_t len, std::string_view hint_ext, uint32_t cx, HBITMAP* phbmp);

// Exposed for unit testing composition cleanly on synthetic covers
bool ComposeThumbnailFromCoverBytes(const uint8_t* cover_bytes, size_t cover_len, FormatKind format, uint32_t cx, HBITMAP* phbmp);

}  // namespace kodabra_thumb
