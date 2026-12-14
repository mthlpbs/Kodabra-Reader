#pragma once

#include <windows.h>
#include <objidl.h>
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
bool ExtractCbrCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img);
bool ExtractMobiCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img);
bool ExtractFb2Cover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img);
bool RenderPdfPage1(const uint8_t* bytes, size_t len, uint32_t max_size, std::vector<uint8_t>& out_png, bool* is_locked = nullptr);

bool RenderThumbnailHBitmap(const uint8_t* bytes, size_t len, std::string_view hint_ext, uint32_t cx, HBITMAP* phbmp);
bool RenderThumbnailFromStream(IStream* stream, uint64_t stream_size, std::string_view hint_ext,
                               uint32_t cx, HBITMAP* phbmp);

// Exposed for unit testing composition cleanly on synthetic covers
bool ComposeThumbnailFromCoverBytes(const uint8_t* cover_bytes, size_t cover_len, uint32_t cx, HBITMAP* phbmp,
                                    std::optional<FormatKind> badge = std::nullopt);

}  // namespace kodabra_thumb
