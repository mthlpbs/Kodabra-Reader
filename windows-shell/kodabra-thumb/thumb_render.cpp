#include "thumb_render.h"
#include "badges_data.h"
#include <shcore.h>
#include <mutex>
#include <span>
#include "zip_reader.h"

#include <memory>
#include <wincodec.h>
#include <winrt/Windows.Data.Pdf.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Storage.Streams.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace kodabra_thumb {

namespace {

constexpr size_t kMaxXmlBytes = 2 * 1024 * 1024;
constexpr size_t kMaxImageBytes = 24 * 1024 * 1024;

template <typename T>
struct ComPtr {
  T* ptr = nullptr;
  ComPtr() = default;
  ~ComPtr() { reset(); }
  ComPtr(const ComPtr&) = delete;
  ComPtr& operator=(const ComPtr&) = delete;
  ComPtr(ComPtr&& o) noexcept : ptr(o.ptr) { o.ptr = nullptr; }
  ComPtr& operator=(ComPtr&& o) noexcept {
    if (this != &o) {
      reset();
      ptr = o.ptr;
      o.ptr = nullptr;
    }
    return *this;
  }
  void reset(T* p = nullptr) {
    if (ptr) ptr->Release();
    ptr = p;
  }
  T** put() {
    reset();
    return &ptr;
  }
  T* operator->() const { return ptr; }
  explicit operator bool() const { return ptr != nullptr; }
};

std::string ToLowerAscii(std::string_view s) {
  std::string out(s);
  for (char& c : out) {
    c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  }
  return out;
}

bool IEquals(std::string_view a, std::string_view b) {
  if (a.size() != b.size()) return false;
  for (size_t i = 0; i < a.size(); ++i) {
    if (std::tolower(static_cast<unsigned char>(a[i])) != std::tolower(static_cast<unsigned char>(b[i]))) {
      return false;
    }
  }
  return true;
}

bool ContainsLower(std::string_view hay, std::string_view needle_lower) {
  return ToLowerAscii(hay).find(needle_lower) != std::string::npos;
}

bool IsRasterImagePath(std::string_view path) {
  std::string lower = ToLowerAscii(path);
  return lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg") ||
         lower.ends_with(".jfif") || lower.ends_with(".webp") || lower.ends_with(".gif") ||
         lower.ends_with(".bmp");
}

bool EndsWithICase(std::string_view s, std::string_view suffix_lower) {
  return ToLowerAscii(s).ends_with(suffix_lower);
}

bool IsIgnoredArchivePath(std::string_view raw_path) {
  size_t pos = 0;
  while (pos <= raw_path.size()) {
    size_t s1 = raw_path.find('/', pos);
    size_t s2 = raw_path.find('\\', pos);
    size_t next = std::min(s1, s2);
    std::string_view seg = (next == std::string_view::npos)
                               ? raw_path.substr(pos)
                               : raw_path.substr(pos, next - pos);
    if (!seg.empty()) {
      if (IEquals(seg, "__MACOSX") || seg.front() == '.') {
        return true;
      }
    }
    if (next == std::string_view::npos) break;
    pos = next + 1;
  }
  return false;
}

bool IsRasterImageBytes(const uint8_t* p, size_t len) {
  if (!p || len < 12) return false;
  if (p[0] == 0xff && p[1] == 0xd8 && p[2] == 0xff) return true;  // JPEG
  if (p[0] == 0x89 && p[1] == 0x50 && p[2] == 0x4e && p[3] == 0x47) return true;  // PNG
  if (p[0] == 0x47 && p[1] == 0x49 && p[2] == 0x46 && p[3] == 0x38) return true;  // GIF
  if (p[0] == 0x52 && p[1] == 0x49 && p[2] == 0x46 && p[3] == 0x46 &&
      p[8] == 0x57 && p[9] == 0x45 && p[10] == 0x42 && p[11] == 0x50) return true;  // WebP
  if (len >= 26 && p[0] == 'B' && p[1] == 'M') return true;  // BMP
  return false;
}

struct IStreamReaderCtx {
  IStream* stream = nullptr;
  uint64_t size = 0;
};

bool StreamReadAt(void* ctx, uint64_t offset, uint8_t* dst, size_t count) {
  auto* sc = static_cast<IStreamReaderCtx*>(ctx);
  if (!sc || !sc->stream) return false;
  if (offset > sc->size || count > sc->size - offset) return false;
  if (count == 0) return true;

  LARGE_INTEGER li{};
  li.QuadPart = static_cast<LONGLONG>(offset);
  if (FAILED(sc->stream->Seek(li, STREAM_SEEK_SET, nullptr))) return false;

  size_t done = 0;
  while (done < count) {
    ULONG chunk = static_cast<ULONG>(std::min<size_t>(count - done, 1024u * 1024u));
    ULONG got = 0;
    HRESULT hr = sc->stream->Read(dst + done, chunk, &got);
    if (FAILED(hr) || got == 0) return false;
    done += got;
  }
  return true;
}

bool ReadWholeReader(const kodabra_zip::ByteReader& reader, size_t max_bytes, std::vector<uint8_t>& out) {
  out.clear();
  if (!reader.read_at || reader.size == 0 || reader.size > max_bytes) return false;
  out.resize(static_cast<size_t>(reader.size));
  return reader.read_at(reader.ctx, 0, out.data(), out.size());
}

uint16_t ReadU16BE(const uint8_t* p) {
  return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}

uint32_t ReadU32BE(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

uint16_t ReadU16LE(const uint8_t* p) {
  return static_cast<uint16_t>(p[0] | (static_cast<uint16_t>(p[1]) << 8));
}

uint32_t ReadU32LE(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

bool DecodeBase64(std::string_view src, size_t max_out, std::vector<uint8_t>& out) {
  out.clear();
  auto val = [](unsigned char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
  };
  uint32_t acc = 0;
  int bits = 0;
  for (unsigned char c : src) {
    if (c == '=' || std::isspace(c)) continue;
    int v = val(c);
    if (v < 0) continue;
    acc = (acc << 6) | static_cast<uint32_t>(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (out.size() >= max_out) return false;
      out.push_back(static_cast<uint8_t>((acc >> bits) & 0xff));
    }
  }
  return !out.empty();
}

int HexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string PercentDecode(std::string_view s) {
  std::string out;
  out.reserve(s.size());
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] == '%' && i + 2 < s.size()) {
      int hi = HexVal(s[i + 1]);
      int lo = HexVal(s[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push_back(static_cast<char>((hi << 4) | lo));
        i += 2;
        continue;
      }
    }
    out.push_back(s[i]);
  }
  return out;
}

std::string NormalizeZipRel(std::string_view base_dir, std::string_view href) {
  std::string clean_href(href);
  size_t q = clean_href.find_first_of("#?");
  if (q != std::string::npos) clean_href.resize(q);

  std::string combined;
  if (base_dir.empty() || (!clean_href.empty() && clean_href[0] == '/')) {
    size_t start = 0;
    while (start < clean_href.size() && clean_href[start] == '/') start++;
    combined = clean_href.substr(start);
  } else {
    std::string_view bd = base_dir;
    while (!bd.empty() && bd.back() == '/') bd.remove_suffix(1);
    combined.assign(bd);
    combined.push_back('/');
    combined.append(clean_href);
  }

  for (char& c : combined) {
    if (c == '\\') c = '/';
  }

  std::vector<std::string_view> parts;
  size_t pos = 0;
  while (pos <= combined.size()) {
    size_t next = combined.find('/', pos);
    std::string_view seg = (next == std::string::npos)
                               ? std::string_view(combined).substr(pos)
                               : std::string_view(combined).substr(pos, next - pos);
    if (!seg.empty() && seg != ".") {
      if (seg == "..") {
        if (!parts.empty()) parts.pop_back();
      } else {
        parts.push_back(seg);
      }
    }
    if (next == std::string::npos) break;
    pos = next + 1;
  }

  std::string result;
  for (size_t i = 0; i < parts.size(); ++i) {
    if (i > 0) result.push_back('/');
    result.append(parts[i]);
  }
  return result;
}

std::optional<std::string> ExtractXmlAttr(std::string_view tag, std::string_view attr_name) {
  std::string lower_tag = ToLowerAscii(tag);
  std::string lower_attr = ToLowerAscii(attr_name);
  size_t start = 0;
  while (true) {
    size_t pos = lower_tag.find(lower_attr, start);
    if (pos == std::string::npos) return std::nullopt;
    bool prev_ok = pos == 0 || std::isspace(static_cast<unsigned char>(lower_tag[pos - 1]));
    size_t after = pos + lower_attr.size();
    if (prev_ok) {
      size_t p = after;
      while (p < lower_tag.size() && std::isspace(static_cast<unsigned char>(lower_tag[p]))) ++p;
      if (p < lower_tag.size() && lower_tag[p] == '=') {
        ++p;
        while (p < lower_tag.size() && std::isspace(static_cast<unsigned char>(lower_tag[p]))) ++p;
        if (p < lower_tag.size() && (lower_tag[p] == '"' || lower_tag[p] == '\'')) {
          char quote = lower_tag[p++];
          size_t val_start = p;
          while (p < lower_tag.size() && lower_tag[p] != quote) ++p;
          if (p < lower_tag.size()) {
            return std::string(tag.substr(val_start, p - val_start));
          }
        }
      }
    }
    start = pos + 1;
  }
}

bool FindAndReadZipEntryReader(const kodabra_zip::ByteReader& reader,
                               const std::vector<kodabra_zip::ZipEntry>& entries,
                               std::string_view target, size_t max_bytes, std::vector<uint8_t>& out) {
  std::string decoded = PercentDecode(target);
  for (std::string_view cand : {target, std::string_view(decoded)}) {
    for (const auto& e : entries) {
      if (e.name == cand) {
        return kodabra_zip::read_entry_reader(reader, e, max_bytes, out);
      }
    }
  }
  for (const auto& e : entries) {
    if (IEquals(e.name, decoded)) {
      return kodabra_zip::read_entry_reader(reader, e, max_bytes, out);
    }
  }
  return false;
}

int NaturalCompare(std::string_view a, std::string_view b) {
  size_t ai = 0, bi = 0;
  while (ai < a.size() && bi < b.size()) {
    unsigned char ca = static_cast<unsigned char>(a[ai]);
    unsigned char cb = static_cast<unsigned char>(b[bi]);
    if (std::isdigit(ca) && std::isdigit(cb)) {
      size_t as = ai;
      while (ai < a.size() && std::isdigit(static_cast<unsigned char>(a[ai]))) ++ai;
      size_t bs = bi;
      while (bi < b.size() && std::isdigit(static_cast<unsigned char>(b[bi]))) ++bi;
      std::string_view sa = a.substr(as, ai - as);
      std::string_view sb = b.substr(bs, bi - bs);
      while (!sa.empty() && sa.front() == '0') sa.remove_prefix(1);
      while (!sb.empty() && sb.front() == '0') sb.remove_prefix(1);
      if (sa.size() != sb.size()) return sa.size() < sb.size() ? -1 : 1;
      int cmp = sa.compare(sb);
      if (cmp != 0) return cmp < 0 ? -1 : 1;
    } else {
      unsigned char la = static_cast<unsigned char>(std::tolower(ca));
      unsigned char lb = static_cast<unsigned char>(std::tolower(cb));
      if (la != lb) return la < lb ? -1 : 1;
      ++ai;
      ++bi;
    }
  }
  if (a.size() == b.size()) return 0;
  return a.size() < b.size() ? -1 : 1;
}

bool DecodeBytesWithWic(IWICImagingFactory* factory, const uint8_t* bytes, size_t len,
                        uint32_t max_w, uint32_t max_h, bool force_exact_size,
                        std::vector<uint8_t>& out_pbgra, uint32_t& out_w, uint32_t& out_h) {
  if (!factory || !bytes || len == 0 || len > kMaxImageBytes) return false;

  ComPtr<IWICStream> stream;
  if (FAILED(factory->CreateStream(stream.put()))) return false;
  if (FAILED(stream->InitializeFromMemory(const_cast<BYTE*>(bytes), static_cast<DWORD>(len)))) return false;

  ComPtr<IWICBitmapDecoder> decoder;
  if (FAILED(factory->CreateDecoderFromStream(stream.ptr, nullptr, WICDecodeMetadataCacheOnDemand, decoder.put()))) {
    return false;
  }

  ComPtr<IWICBitmapFrameDecode> frame;
  if (FAILED(decoder->GetFrame(0, frame.put()))) return false;

  UINT src_w = 0, src_h = 0;
  if (FAILED(frame->GetSize(&src_w, &src_h)) || src_w == 0 || src_h == 0) return false;

  uint32_t dst_w = src_w;
  uint32_t dst_h = src_h;
  if (force_exact_size) {
    dst_w = max_w;
    dst_h = max_h;
  } else {
    double scale_w = static_cast<double>(max_w) / static_cast<double>(src_w);
    double scale_h = static_cast<double>(max_h) / static_cast<double>(src_h);
    double scale = std::min(scale_w, scale_h);
    dst_w = static_cast<uint32_t>(std::clamp(std::lround(src_w * scale), 8L, static_cast<long>(max_w)));
    dst_h = static_cast<uint32_t>(std::clamp(std::lround(src_h * scale), 8L, static_cast<long>(max_h)));
  }

  ComPtr<IWICBitmapSource> source;
  if (dst_w != src_w || dst_h != src_h) {
    ComPtr<IWICBitmapScaler> scaler;
    if (FAILED(factory->CreateBitmapScaler(scaler.put()))) return false;
    WICBitmapInterpolationMode interp = (dst_w <= 64 && dst_h <= 64)
                                            ? WICBitmapInterpolationModeFant
                                            : WICBitmapInterpolationModeHighQualityCubic;
    if (FAILED(scaler->Initialize(frame.ptr, dst_w, dst_h, interp))) return false;
    if (FAILED(scaler->QueryInterface(IID_PPV_ARGS(source.put())))) return false;
  } else {
    if (FAILED(frame->QueryInterface(IID_PPV_ARGS(source.put())))) return false;
  }

  ComPtr<IWICFormatConverter> conv;
  if (FAILED(factory->CreateFormatConverter(conv.put()))) return false;
  if (FAILED(conv->Initialize(source.ptr, GUID_WICPixelFormat32bppPBGRA,
                              WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom))) {
    return false;
  }

  out_w = dst_w;
  out_h = dst_h;
  uint32_t stride = dst_w * 4;
  out_pbgra.resize(static_cast<size_t>(stride) * dst_h);
  if (FAILED(conv->CopyPixels(nullptr, stride, static_cast<UINT>(out_pbgra.size()), out_pbgra.data()))) {
    return false;
  }
  return true;
}

}  // namespace

std::optional<FormatKind> FormatFromExtension(std::string_view ext) {
  if (!ext.empty() && ext.front() == '.') ext.remove_prefix(1);
  std::string lower = ToLowerAscii(ext);
  if (lower == "pdf") return FormatKind::Pdf;
  if (lower == "epub") return FormatKind::Epub;
  if (lower == "cbz") return FormatKind::Cbz;
  if (lower == "mobi" || lower == "prc" || lower == "azw") return FormatKind::Mobi;
  if (lower == "fb2" || lower == "fbz") return FormatKind::Fb2;
  if (lower == "cbr" || lower == "cb7") return FormatKind::Cbr;
  if (lower == "md" || lower == "markdown" || lower == "mdown" || lower == "mkd" || lower == "mkdn") {
    return FormatKind::Md;
  }
  return std::nullopt;
}

std::optional<size_t> FindPdfHeaderOffset(const uint8_t* bytes, size_t len) {
  if (!bytes || len < 5) return std::nullopt;
  size_t limit = std::min<size_t>(len, 1024);
  for (size_t i = 0; i + 5 <= limit; ++i) {
    if (std::memcmp(bytes + i, "%PDF-", 5) == 0) {
      return i;
    }
  }
  return std::nullopt;
}

std::optional<FormatKind> DetectFormat(const uint8_t* bytes, size_t len, std::string_view hint_ext) {
  if (FindPdfHeaderOffset(bytes, len).has_value()) {
    return FormatKind::Pdf;
  }
  if (bytes && len > 68 && (std::memcmp(bytes + 60, "BOOKMOBI", 8) == 0 || std::memcmp(bytes + 60, "TEXtREAd", 8) == 0)) {
    return FormatKind::Mobi;
  }
  if (bytes && ((len >= 4 && std::memcmp(bytes, "Rar!", 4) == 0) ||
                (len >= 6 && std::memcmp(bytes, "7z\xBC\xAF\x27\x1C", 6) == 0))) {
    return FormatKind::Cbr;
  }
  if (bytes && len >= 2 && bytes[0] == 'P' && bytes[1] == 'K') {
    std::vector<kodabra_zip::ZipEntry> entries;
    if (kodabra_zip::parse_entries(bytes, len, entries)) {
      bool has_fb2 = false;
      for (const auto& e : entries) {
        if (IEquals(e.name, "META-INF/container.xml")) {
          return FormatKind::Epub;
        }
        if (IEquals(e.name, "mimetype")) {
          std::vector<uint8_t> mime;
          if (kodabra_zip::read_entry(bytes, len, e, 256, mime)) {
            std::string_view sv(reinterpret_cast<const char*>(mime.data()), mime.size());
            if (sv.starts_with("application/epub+zip")) return FormatKind::Epub;
          }
        }
        if (!e.is_dir && EndsWithICase(e.name, ".fb2")) {
          has_fb2 = true;
        }
      }
      if (has_fb2) return FormatKind::Fb2;
    }
    if (auto ext = FormatFromExtension(hint_ext)) return ext;
    return FormatKind::Cbz;
  }
  if (bytes && len > 0) {
    size_t head_len = std::min<size_t>(len, 4096);
    std::string_view head(reinterpret_cast<const char*>(bytes), head_len);
    if (ContainsLower(head, "<fictionbook")) {
      return FormatKind::Fb2;
    }
  }
  return FormatFromExtension(hint_ext);
}

bool ExtractEpubCoverFromReader(const kodabra_zip::ByteReader& reader,
                                const std::vector<kodabra_zip::ZipEntry>& entries,
                                std::vector<uint8_t>& out_img) {
  out_img.clear();

  std::vector<uint8_t> container_bytes;
  if (FindAndReadZipEntryReader(reader, entries, "META-INF/container.xml", kMaxXmlBytes, container_bytes)) {
    std::string_view container(reinterpret_cast<const char*>(container_bytes.data()), container_bytes.size());
    if (auto opf_rel = ExtractXmlAttr(container, "full-path")) {
      std::string opf_dir;
      size_t slash = opf_rel->rfind('/');
      if (slash != std::string::npos) opf_dir = opf_rel->substr(0, slash);

      std::vector<uint8_t> opf_bytes;
      if (FindAndReadZipEntryReader(reader, entries, *opf_rel, kMaxXmlBytes, opf_bytes)) {
        std::string_view opf(reinterpret_cast<const char*>(opf_bytes.data()), opf_bytes.size());
        std::string meta_cover_id;
        struct OpfItem {
          std::string id;
          std::string href;
          std::string media_type;
          std::string props;
        };
        std::vector<OpfItem> items;

        size_t pos = 0;
        while (true) {
          size_t tag_start = opf.find('<', pos);
          if (tag_start == std::string_view::npos) break;
          size_t tag_end = opf.find('>', tag_start);
          if (tag_end == std::string_view::npos) break;
          std::string_view tag = opf.substr(tag_start, tag_end - tag_start + 1);
          std::string tag_low = ToLowerAscii(tag);

          if (meta_cover_id.empty() && tag_low.starts_with("<meta")) {
            auto name = ExtractXmlAttr(tag, "name");
            if (name && IEquals(*name, "cover")) {
              if (auto content = ExtractXmlAttr(tag, "content")) {
                meta_cover_id = *content;
              }
            }
          } else if (tag_low.starts_with("<item") && !tag_low.starts_with("<itemref")) {
            if (auto href = ExtractXmlAttr(tag, "href")) {
              items.push_back(OpfItem{
                  ExtractXmlAttr(tag, "id").value_or(""),
                  std::move(*href),
                  ExtractXmlAttr(tag, "media-type").value_or(""),
                  ExtractXmlAttr(tag, "properties").value_or(""),
              });
            }
          }
          pos = tag_end + 1;
        }

        auto is_raster_item = [](const OpfItem& it) {
          std::string mt = ToLowerAscii(it.media_type);
          return (mt.starts_with("image/") && mt.find("svg") == std::string::npos) || IsRasterImagePath(it.href);
        };

        auto try_pick = [&](auto pred) -> bool {
          for (const auto& it : items) {
            if (is_raster_item(it) && pred(it)) {
              std::string rel_path = NormalizeZipRel(opf_dir, it.href);
              if (FindAndReadZipEntryReader(reader, entries, rel_path, kMaxImageBytes, out_img) &&
                  !out_img.empty() && IsRasterImageBytes(out_img.data(), out_img.size())) {
                return true;
              }
            }
          }
          return false;
        };

        if (try_pick([](const OpfItem& it) { return ContainsLower(it.props, "cover-image"); })) return true;
        if (!meta_cover_id.empty() && try_pick([&](const OpfItem& it) { return it.id == meta_cover_id; })) return true;
        if (try_pick([](const OpfItem& it) {
              return ContainsLower(it.id, "cover") || ContainsLower(it.href, "cover");
            })) {
          return true;
        }
        if (try_pick([](const OpfItem&) { return true; })) return true;
      }
    }
  }

  // Fallback: scan all raster images inside ZIP preferring cover names
  std::vector<const kodabra_zip::ZipEntry*> imgs;
  for (const auto& e : entries) {
    if (!e.is_dir && !IsIgnoredArchivePath(e.name) && IsRasterImagePath(e.name)) {
      imgs.push_back(&e);
    }
  }
  std::sort(imgs.begin(), imgs.end(), [](const kodabra_zip::ZipEntry* a, const kodabra_zip::ZipEntry* b) {
    bool ac = ContainsLower(a->name, "cover");
    bool bc = ContainsLower(b->name, "cover");
    if (ac != bc) return ac > bc;
    return NaturalCompare(a->name, b->name) < 0;
  });
  for (const auto* e : imgs) {
    if (kodabra_zip::read_entry_reader(reader, *e, kMaxImageBytes, out_img) &&
        !out_img.empty() && IsRasterImageBytes(out_img.data(), out_img.size())) {
      return true;
    }
  }
  return false;
}

bool ExtractEpubCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  kodabra_zip::MemReaderCtx mem{bytes, len};
  kodabra_zip::ByteReader reader = kodabra_zip::MakeMemoryReader(mem);
  std::vector<kodabra_zip::ZipEntry> entries;
  if (!kodabra_zip::parse_entries_reader(reader, entries)) return false;
  return ExtractEpubCoverFromReader(reader, entries, out_img);
}

namespace {

struct Archive;
struct ArchiveEntry;

struct ComicArchiveSource {
  const kodabra_zip::ByteReader& reader;
  uint64_t position = 0;
  std::array<uint8_t, 64 * 1024> buffer{};

  static intptr_t Read(Archive*, void* data, const void** block) {
    auto& source = *static_cast<ComicArchiveSource*>(data);
    size_t count = static_cast<size_t>(
        std::min<uint64_t>(source.buffer.size(), source.reader.size - source.position));
    *block = source.buffer.data();
    if (count && !source.reader.read_at(source.reader.ctx, source.position, source.buffer.data(), count)) {
      return -1;
    }
    source.position += count;
    return static_cast<intptr_t>(count);
  }

  static int64_t Skip(Archive*, void* data, int64_t count) {
    auto& source = *static_cast<ComicArchiveSource*>(data);
    if (count <= 0) return 0;
    count = static_cast<int64_t>(std::min<uint64_t>(count, source.reader.size - source.position));
    source.position += count;
    return count;
  }
};

bool ExtractSystemArchiveCover(const kodabra_zip::ByteReader& reader, bool zip,
                               std::vector<uint8_t>& out_img) {
  // Recent Windows versions ship libarchive for Explorer archive support.
  std::unique_ptr<std::remove_pointer_t<HMODULE>, decltype(&FreeLibrary)> module(
      LoadLibraryExW(L"archiveint.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32), FreeLibrary);
  if (!module) return false;

  auto symbol = [&](const char* name) { return GetProcAddress(module.get(), name); };
  using Status = int (*)(Archive*);
  auto create = reinterpret_cast<Archive* (*)()>(symbol("archive_read_new"));
  auto destroy = reinterpret_cast<Status>(symbol("archive_read_free"));
  auto enable = reinterpret_cast<Status>(
      symbol(zip ? "archive_read_support_format_zip" : "archive_read_support_format_rar"));
  auto enable_rar5 = reinterpret_cast<Status>(symbol("archive_read_support_format_rar5"));
  auto open = reinterpret_cast<int (*)(Archive*, void*, int (*)(Archive*, void*),
                                       decltype(&ComicArchiveSource::Read),
                                       decltype(&ComicArchiveSource::Skip), int (*)(Archive*, void*))>(
      symbol("archive_read_open2"));
  auto next = reinterpret_cast<int (*)(Archive*, ArchiveEntry**)>(symbol("archive_read_next_header"));
  auto name = reinterpret_cast<const char* (*)(ArchiveEntry*)>(symbol("archive_entry_pathname_utf8"));
  auto read = reinterpret_cast<intptr_t (*)(Archive*, void*, size_t)>(symbol("archive_read_data"));
  if (!create || !destroy || !enable || !open || !next || !name || !read) return false;

  ComicArchiveSource source{reader};
  std::unique_ptr<Archive, Status> archive(create(), destroy);
  if (!archive || enable(archive.get()) != 0) return false;
  if (!zip && enable_rar5) enable_rar5(archive.get());
  if (open(archive.get(), &source, nullptr, ComicArchiveSource::Read, ComicArchiveSource::Skip, nullptr) != 0) {
    return false;
  }

  std::string first_page;
  std::vector<uint8_t> best_image;
  std::vector<uint8_t> image;
  std::array<uint8_t, 16 * 1024> block{};
  ArchiveEntry* entry = nullptr;
  constexpr int kArchiveWarn = -20;
  while (true) {
    int status = next(archive.get(), &entry);
    if (status != 0 && status != kArchiveWarn) break;
    const char* path = name(entry);
    if (!path || IsIgnoredArchivePath(path) || !IsRasterImagePath(path) ||
        (!first_page.empty() && NaturalCompare(path, first_page) >= 0)) {
      continue;
    }

    image.clear();
    intptr_t count;
    while ((count = read(archive.get(), block.data(), block.size())) > 0) {
      if (static_cast<size_t>(count) > kMaxImageBytes - image.size()) break;
      image.insert(image.end(), block.data(), block.data() + count);
      if (image.size() == static_cast<size_t>(count) && image.size() >= 26 &&
          !IsRasterImageBytes(image.data(), image.size())) {
        break;
      }
    }
    if (count == 0 && IsRasterImageBytes(image.data(), image.size())) {
      first_page = path;
      best_image.swap(image);
    }
  }
  if (best_image.empty()) return false;
  out_img = std::move(best_image);
  return true;
}

}  // namespace

bool ExtractCbzCoverFromReader(const kodabra_zip::ByteReader& reader,
                               const std::vector<kodabra_zip::ZipEntry>& entries,
                               std::vector<uint8_t>& out_img) {
  out_img.clear();
  std::vector<const kodabra_zip::ZipEntry*> imgs;
  for (const auto& e : entries) {
    if (!e.is_dir && !IsIgnoredArchivePath(e.name) && IsRasterImagePath(e.name)) {
      imgs.push_back(&e);
    }
  }
  std::sort(imgs.begin(), imgs.end(), [](const kodabra_zip::ZipEntry* a, const kodabra_zip::ZipEntry* b) {
    return NaturalCompare(a->name, b->name) < 0;
  });

  size_t limit = std::min<size_t>(8, imgs.size());
  for (size_t i = 0; i < limit; ++i) {
    if (kodabra_zip::read_entry_reader(reader, *imgs[i], kMaxImageBytes, out_img) &&
        !out_img.empty() && IsRasterImageBytes(out_img.data(), out_img.size())) {
      return true;
    }
  }
  return false;
}

bool ExtractCbzCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  kodabra_zip::MemReaderCtx mem{bytes, len};
  kodabra_zip::ByteReader reader = kodabra_zip::MakeMemoryReader(mem);
  std::vector<kodabra_zip::ZipEntry> entries;
  return (kodabra_zip::parse_entries_reader(reader, entries) &&
          ExtractCbzCoverFromReader(reader, entries, out_img)) ||
         ExtractSystemArchiveCover(reader, true, out_img);
}

bool ExtractCbrCoverFromReader(const kodabra_zip::ByteReader& reader, std::vector<uint8_t>& out_img) {
  out_img.clear();
  if (!reader.read_at || reader.size < 16) return false;

  uint8_t sig[16]{};
  if (!reader.read_at(reader.ctx, 0, sig, sizeof(sig))) return false;
  if (sig[0] == 'P' && sig[1] == 'K') {
    std::vector<kodabra_zip::ZipEntry> entries;
    return (kodabra_zip::parse_entries_reader(reader, entries) &&
            ExtractCbzCoverFromReader(reader, entries, out_img)) ||
           ExtractSystemArchiveCover(reader, true, out_img);
  }

  bool is_rar5 = std::memcmp(sig, "Rar!\x1a\x07\x01\x00", 8) == 0;
  bool is_rar4 = !is_rar5 && std::memcmp(sig, "Rar!\x1a\x07\x00", 7) == 0;
  if (!is_rar4 && !is_rar5) return false;
  if (ExtractSystemArchiveCover(reader, false, out_img)) return true;

  struct RarSlice {
    std::string name;
    uint64_t offset;
    size_t size;
  };
  std::vector<RarSlice> imgs;

  if (is_rar4) {
    uint64_t pos = 7;
    while (pos + 7 <= reader.size) {
      uint8_t base_hdr[7]{};
      if (!reader.read_at(reader.ctx, pos, base_hdr, 7)) break;
      uint8_t head_type = base_hdr[2];
      uint16_t flags = ReadU16LE(base_hdr + 3);
      uint16_t head_size = ReadU16LE(base_hdr + 5);
      if (head_size < 7 || pos > reader.size - head_size) break;

      std::vector<uint8_t> hdr(head_size);
      if (!reader.read_at(reader.ctx, pos, hdr.data(), head_size)) break;

      uint64_t add_size = 0;
      if ((flags & 0x8000u) || head_type == 0x74) {
        if (head_size < 11) break;
        add_size = ReadU32LE(hdr.data() + 7);
        if (head_type == 0x74 && (flags & 0x0100u) && head_size >= 36) {
          add_size += static_cast<uint64_t>(ReadU32LE(hdr.data() + 32)) << 32;
        }
      }
      if (head_type == 0x7b) break;  // ENDARC
      uint64_t data_start = pos + head_size;
      if (add_size > reader.size - data_start) break;

      if (head_type == 0x74 && head_size >= 32) {
        uint8_t method = hdr[25];
        uint16_t name_sz = ReadU16LE(hdr.data() + 26);
        size_t name_off = (flags & 0x0100u) ? 40u : 32u;
        bool is_encrypted = (flags & 0x0004u) != 0;
        bool is_split = (flags & 0x0003u) != 0;
        bool is_dir = (flags & 0x00e0u) == 0x00e0u;
        if (!is_encrypted && !is_split && !is_dir && method == 0x30 &&
            add_size > 0 && add_size <= kMaxImageBytes &&
            name_off + name_sz <= head_size) {
          std::string name(reinterpret_cast<const char*>(hdr.data() + name_off), name_sz);
          size_t nul = name.find('\0');
          if (nul != std::string::npos) name.resize(nul);
          for (char& c : name) if (c == '\\') c = '/';
          if (!IsIgnoredArchivePath(name) && IsRasterImagePath(name)) {
            imgs.push_back({std::move(name), data_start, static_cast<size_t>(add_size)});
          }
        }
      }
      pos = data_start + add_size;
    }
  } else {
    auto read_vint_buf = [](const uint8_t* buf, size_t blen, size_t& cur, uint64_t& val) -> bool {
      val = 0;
      unsigned shift = 0;
      for (int i = 0; i < 10 && cur < blen; ++i) {
        uint8_t b = buf[cur++];
        val |= static_cast<uint64_t>(b & 0x7f) << shift;
        if (!(b & 0x80)) return true;
        shift += 7;
      }
      return false;
    };
    uint64_t pos = 8;
    while (pos + 7 <= reader.size) {
      size_t pre_len = static_cast<size_t>(std::min<uint64_t>(16u, reader.size - pos));
      uint8_t pre[16]{};
      if (!reader.read_at(reader.ctx, pos, pre, pre_len)) break;
      size_t pcur = 4;
      uint64_t hsz = 0;
      if (!read_vint_buf(pre, pre_len, pcur, hsz) || hsz == 0 || hsz > 1024ull * 1024ull) break;
      uint64_t body_start = pos + pcur;
      if (body_start > reader.size || hsz > reader.size - body_start) break;

      std::vector<uint8_t> body(static_cast<size_t>(hsz));
      if (!reader.read_at(reader.ctx, body_start, body.data(), body.size())) break;

      size_t cur = 0;
      uint64_t htype = 0, hflags = 0;
      if (!read_vint_buf(body.data(), body.size(), cur, htype) ||
          !read_vint_buf(body.data(), body.size(), cur, hflags)) {
        break;
      }
      uint64_t extra_sz = 0, data_sz = 0;
      if ((hflags & 0x01u) && !read_vint_buf(body.data(), body.size(), cur, extra_sz)) break;
      if ((hflags & 0x02u) && !read_vint_buf(body.data(), body.size(), cur, data_sz)) break;
      if (htype == 5 || htype == 4) break;  // ENDARC or archive encryption

      uint64_t head_end = body_start + hsz;
      if (data_sz > reader.size - head_end) break;

      bool is_split = (hflags & 0x18u) != 0;
      if (htype == 2 && !is_split && data_sz > 0 && data_sz <= kMaxImageBytes) {
        uint64_t fflags = 0, unp = 0, attrs = 0, comp = 0, host_os = 0, name_len = 0;
        if (read_vint_buf(body.data(), body.size(), cur, fflags) &&
            read_vint_buf(body.data(), body.size(), cur, unp) &&
            read_vint_buf(body.data(), body.size(), cur, attrs)) {
          bool ok_hdr = true;
          if (fflags & 0x02u) { if (cur + 4 > body.size()) ok_hdr = false; else cur += 4; }
          if (ok_hdr && (fflags & 0x04u)) { if (cur + 4 > body.size()) ok_hdr = false; else cur += 4; }
          if (ok_hdr &&
              read_vint_buf(body.data(), body.size(), cur, comp) &&
              read_vint_buf(body.data(), body.size(), cur, host_os) &&
              read_vint_buf(body.data(), body.size(), cur, name_len)) {
            if (extra_sz <= body.size() && cur <= body.size() - extra_sz &&
                name_len <= (body.size() - extra_sz) - cur) {
              std::string name(reinterpret_cast<const char*>(body.data() + cur), static_cast<size_t>(name_len));
              for (char& c : name) if (c == '\\') c = '/';
              uint64_t method = (comp >> 7) & 0x07u;
              if (!(fflags & 0x01u) && method == 0 && !IsIgnoredArchivePath(name) && IsRasterImagePath(name)) {
                imgs.push_back({std::move(name), head_end, static_cast<size_t>(data_sz)});
              }
            }
          }
        }
      }
      pos = head_end + data_sz;
    }
  }

  if (imgs.empty()) return false;
  std::sort(imgs.begin(), imgs.end(), [](const RarSlice& a, const RarSlice& b) {
    return NaturalCompare(a.name, b.name) < 0;
  });

  size_t limit = std::min<size_t>(8, imgs.size());
  for (size_t i = 0; i < limit; ++i) {
    const auto& sl = imgs[i];
    out_img.resize(sl.size);
    if (reader.read_at(reader.ctx, sl.offset, out_img.data(), sl.size) &&
        IsRasterImageBytes(out_img.data(), out_img.size())) {
      return true;
    }
  }
  out_img.clear();
  return false;
}

bool ExtractCbrCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  kodabra_zip::MemReaderCtx mem{bytes, len};
  return ExtractCbrCoverFromReader(kodabra_zip::MakeMemoryReader(mem), out_img);
}

bool ExtractMobiCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  if (!bytes || len < 86) return false;
  uint16_t num_recs = ReadU16BE(bytes + 76);
  if (num_recs == 0 || 78ull + static_cast<size_t>(num_recs) * 8ull > len) return false;

  std::vector<uint32_t> offs(num_recs);
  for (uint16_t i = 0; i < num_recs; ++i) {
    offs[i] = ReadU32BE(bytes + 78 + static_cast<size_t>(i) * 8);
  }
  auto rec_span = [&](uint32_t idx, const uint8_t*& rptr, size_t& rlen) -> bool {
    if (idx >= num_recs) return false;
    uint32_t start = offs[idx];
    uint32_t end = (idx + 1 < num_recs) ? offs[idx + 1] : static_cast<uint32_t>(std::min<size_t>(len, UINT32_MAX));
    if (start >= len || end <= start || end > len) return false;
    rptr = bytes + start;
    rlen = end - start;
    return true;
  };

  const uint8_t* r0 = nullptr;
  size_t r0_len = 0;
  if (!rec_span(0, r0, r0_len) || r0_len < 0x84) return false;
  if (std::memcmp(r0 + 16, "MOBI", 4) != 0) return false;
  uint32_t mobi_len = ReadU32BE(r0 + 20);
  uint32_t first_img = ReadU32BE(r0 + 0x6c);
  if (first_img == 0xffffffffu || first_img >= num_recs) return false;

  int64_t cover_off = -1;
  int64_t thumb_off = -1;
  uint32_t exth_flags = ReadU32BE(r0 + 0x80);
  if ((exth_flags & 0x40u) != 0 && mobi_len <= r0_len - 16) {
    size_t eo = 16 + static_cast<size_t>(mobi_len);
    if (eo + 12 <= r0_len && std::memcmp(r0 + eo, "EXTH", 4) == 0) {
      uint32_t cnt = ReadU32BE(r0 + eo + 8);
      size_t p = eo + 12;
      for (uint32_t i = 0; i < cnt && p + 8 <= r0_len; ++i) {
        uint32_t type = ReadU32BE(r0 + p);
        uint32_t elen = ReadU32BE(r0 + p + 4);
        if (elen < 8 || elen > r0_len - p) break;
        if (type == 201 && elen >= 12) cover_off = ReadU32BE(r0 + p + 8);
        else if (type == 202 && elen >= 12 && thumb_off < 0) thumb_off = ReadU32BE(r0 + p + 8);
        p += elen;
      }
    }
  }

  for (int64_t rel : {cover_off, thumb_off}) {
    if (rel >= 0 && first_img + static_cast<uint64_t>(rel) < num_recs) {
      const uint8_t* ip = nullptr;
      size_t ilen = 0;
      if (rec_span(first_img + static_cast<uint32_t>(rel), ip, ilen) && IsRasterImageBytes(ip, ilen)) {
        out_img.assign(ip, ip + ilen);
        return true;
      }
    }
  }
  uint32_t scan_end = std::min<uint32_t>(num_recs, first_img + 8);
  for (uint32_t i = first_img; i < scan_end; ++i) {
    const uint8_t* ip = nullptr;
    size_t ilen = 0;
    if (rec_span(i, ip, ilen) && IsRasterImageBytes(ip, ilen)) {
      out_img.assign(ip, ip + ilen);
      return true;
    }
  }
  return false;
}

bool ExtractFb2Cover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  if (!bytes || len == 0) return false;

  std::vector<uint8_t> xml_storage;
  std::string_view xml;
  if (len >= 2 && bytes[0] == 'P' && bytes[1] == 'K') {
    std::vector<kodabra_zip::ZipEntry> entries;
    if (!kodabra_zip::parse_entries(bytes, len, entries)) return false;
    for (const auto& e : entries) {
      if (!e.is_dir && EndsWithICase(e.name, ".fb2")) {
        if (kodabra_zip::read_entry(bytes, len, e, 16 * 1024 * 1024, xml_storage) && !xml_storage.empty()) {
          xml = std::string_view(reinterpret_cast<const char*>(xml_storage.data()), xml_storage.size());
          break;
        }
      }
    }
    if (xml.empty()) return false;
  } else {
    size_t use_len = std::min<size_t>(len, 16 * 1024 * 1024);
    xml = std::string_view(reinterpret_cast<const char*>(bytes), use_len);
  }

  std::string lower_xml = ToLowerAscii(xml);
  std::string cover_id;
  size_t cov_open = lower_xml.find("<coverpage");
  if (cov_open != std::string::npos) {
    size_t cov_close = lower_xml.find("</coverpage>", cov_open);
    if (cov_close != std::string::npos) {
      std::string_view cov_block = xml.substr(cov_open, cov_close - cov_open);
      size_t pos = 0;
      while (pos < cov_block.size()) {
        size_t ts = cov_block.find('<', pos);
        if (ts == std::string_view::npos) break;
        size_t te = cov_block.find('>', ts);
        if (te == std::string_view::npos) break;
        std::string_view tag = cov_block.substr(ts, te - ts + 1);
        for (const char* an : {"l:href", "xlink:href", "href"}) {
          if (auto v = ExtractXmlAttr(tag, an)) {
            if (!v->empty() && v->front() == '#') cover_id = v->substr(1);
            else cover_id = *v;
            break;
          }
        }
        if (!cover_id.empty()) break;
        pos = te + 1;
      }
    }
  }

  std::vector<uint8_t> first_valid;
  size_t search_pos = 0;
  while (true) {
    size_t b_start = lower_xml.find("<binary", search_pos);
    if (b_start == std::string::npos) break;
    size_t tag_end = lower_xml.find('>', b_start);
    if (tag_end == std::string::npos) break;
    size_t b_end = lower_xml.find("</binary>", tag_end + 1);
    if (b_end == std::string::npos) break;

    std::string_view b_tag = xml.substr(b_start, tag_end - b_start + 1);
    auto bid = ExtractXmlAttr(b_tag, "id");
    std::string_view b64 = xml.substr(tag_end + 1, b_end - (tag_end + 1));

    std::vector<uint8_t> decoded;
    if (DecodeBase64(b64, kMaxImageBytes, decoded) && IsRasterImageBytes(decoded.data(), decoded.size())) {
      if (!cover_id.empty() && bid && *bid == cover_id) {
        out_img = std::move(decoded);
        return true;
      }
      if (first_valid.empty()) first_valid = std::move(decoded);
    }
    search_pos = b_end + 9;
  }

  if (!first_valid.empty()) {
    out_img = std::move(first_valid);
    return true;
  }
  return false;
}

static bool RenderPdf(const uint8_t* pdf_start, const uint8_t* pdf_end,
                      const winrt::Windows::Storage::Streams::IRandomAccessStream& input,
                      uint32_t max_size, std::vector<uint8_t>& out_png, bool& locked) {
  out_png.clear();

  // Explorer/dllhost calls IThumbnailProvider on an STA thread where C++/WinRT async .get()
  // throws E_ILLEGAL_METHOD_CALL. Run the WinRT PDF render inside a dedicated MTA worker thread.
  bool ok = false;
  std::thread worker([&]() {
    bool did_winrt = false;
    try {
      winrt::init_apartment(winrt::apartment_type::multi_threaded);
      did_winrt = true;
    } catch (const winrt::hresult_error& e) {
      if (e.code() != RPC_E_CHANGED_MODE) return;
    }

    try {
      using namespace winrt::Windows::Storage::Streams;
      using namespace winrt::Windows::Data::Pdf;

      IRandomAccessStream mem = input;
      if (!mem) {
        mem = InMemoryRandomAccessStream();
        auto out_stream = mem.GetOutputStreamAt(0);
        DataWriter writer(out_stream);
        writer.WriteBytes(winrt::array_view<const uint8_t>(pdf_start, pdf_end));
        writer.StoreAsync().get();
        writer.FlushAsync().get();
        writer.DetachStream();
      }
      mem.Seek(0);

      PdfDocument doc{nullptr};
      try {
        doc = PdfDocument::LoadFromStreamAsync(mem).get();
      } catch (const winrt::hresult_error& error) {
        // Do not mistake a corrupt file, unsupported PDF, or I/O error for a lock.
        locked = error.code() == HRESULT_FROM_WIN32(ERROR_WRONG_PASSWORD);
        throw;
      }
      if (doc && doc.PageCount() > 0) {
        auto page = doc.GetPage(0);
        auto sz = page.Size();
        double pw = std::max<double>(1.0, sz.Width);
        double ph = std::max<double>(1.0, sz.Height);
        double target = static_cast<double>(std::clamp(max_size, 16u, 1024u));
        double scale = std::clamp(std::min(target / pw, target / ph), 0.1, 4.0);
        uint32_t dest_w = static_cast<uint32_t>(std::max(1L, std::lround(pw * scale)));
        uint32_t dest_h = static_cast<uint32_t>(std::max(1L, std::lround(ph * scale)));

        PdfPageRenderOptions opts;
        opts.DestinationWidth(dest_w);
        opts.DestinationHeight(dest_h);

        InMemoryRandomAccessStream out_mem;
        page.RenderToStreamAsync(out_mem, opts).get();

        uint64_t sz64 = out_mem.Size();
        if (sz64 > 0 && sz64 <= kMaxImageBytes) {
          uint32_t byte_len = static_cast<uint32_t>(sz64);
          auto in_stream = out_mem.GetInputStreamAt(0);
          DataReader reader(in_stream);
          reader.LoadAsync(byte_len).get();
          out_png.resize(byte_len);
          reader.ReadBytes(winrt::array_view<uint8_t>(out_png));
          ok = true;
        }
      }
    } catch (...) {
      out_png.clear();
      ok = false;
    }

    if (did_winrt) {
      winrt::uninit_apartment();
    }
  });
  // An apartment-bound Explorer stream can dispatch reads back to this STA.
  // Service COM calls while waiting for the PDF worker.
  if (input) {
    HANDLE thread = worker.native_handle();
    DWORD index = 0;
    CoWaitForMultipleHandles(COWAIT_DISPATCH_CALLS, INFINITE, 1, &thread, &index);
  }
  worker.join();
  return ok;
}

bool RenderPdfPage1(const uint8_t* bytes, size_t len, uint32_t max_size, std::vector<uint8_t>& out_png, bool* is_locked) {
  out_png.clear();
  const auto offset = FindPdfHeaderOffset(bytes, len);
  if (!offset) return false;
  bool locked = false;
  const bool rendered = RenderPdf(bytes + *offset, bytes + len, nullptr, max_size, out_png, locked);
  if (is_locked) *is_locked = locked;
  return rendered;
}

// Let Windows.Data.Pdf seek directly in Explorer's stream. This avoids reading
// and copying the entire document into a vector and then a WinRT memory stream.
static bool RenderPdfStream(IStream* stream, uint32_t cx, std::vector<uint8_t>& cover, bool& locked) {
  using winrt::Windows::Storage::Streams::IRandomAccessStream;
  IRandomAccessStream input{nullptr};
  if (FAILED(stream->Seek({}, STREAM_SEEK_SET, nullptr)) ||
      FAILED(CreateRandomAccessStreamOverStream(stream, BSOS_DEFAULT,
             winrt::guid_of<IRandomAccessStream>(), winrt::put_abi(input)))) return false;
  winrt::com_ptr<IAgileObject> agile = input.try_as<IAgileObject>();
  if (!agile) return false;
  return RenderPdf(nullptr, nullptr, input, cx, cover, locked);
}

namespace {
std::span<const uint8_t> BadgeBytes(FormatKind kind) {
  switch (kind) {
    case FormatKind::Pdf: return kBadgePdf;
    case FormatKind::Epub: return kBadgeEpub;
    case FormatKind::Cbz: return kBadgeCbz;
    case FormatKind::Cbr: return kBadgeCbr;
    case FormatKind::Fb2: return kBadgeFb2;
    case FormatKind::Mobi: return kBadgeMobi;
    case FormatKind::Md: return kBadgeMd;
  }
  return {};
}

void PaintBadge(IWICImagingFactory* factory, FormatKind kind, uint32_t width, uint32_t height,
                std::vector<uint8_t>& pixels) {
  const uint32_t edge = std::min(width, height);
  if (edge < 12) return;
  const uint32_t inset = std::max(1u, edge / 24);
  // Home tiles need a larger proportion of the cover for legible lettering.
  const uint32_t size = std::min(edge - inset * 2, std::clamp((edge + 2) / 4, 16u, 128u));
  struct Badge { uint32_t size = 0; std::vector<uint8_t> pixels; };
  // Keep one scaled variant per format. Never cache document data in the DLL.
  static Badge badges[static_cast<size_t>(FormatKind::Md) + 1];
  static std::mutex guard;
  std::lock_guard lock(guard);
  auto& badge = badges[static_cast<size_t>(kind)];
  if (badge.size != size) {
    const auto png = BadgeBytes(kind);
    uint32_t w, h;
    badge.size = 0;
    if (!DecodeBytesWithWic(factory, png.data(), png.size(), size, size, true, badge.pixels, w, h)) return;
    badge.size = size;
  }
  // WIC and Explorer both use premultiplied BGRA. Preserve the folded corner.
  for (uint32_t y = 0; y < size; ++y) {
    for (uint32_t x = 0; x < size; ++x) {
      const auto* src = &badge.pixels[4 * (y * size + x)];
      auto* dst = &pixels[4 * ((y + inset) * width + x + inset)];
      for (int c = 0; c < 4; ++c)
        dst[c] = static_cast<uint8_t>(src[c] + (dst[c] * (255 - src[3]) + 127) / 255);
    }
  }
}
}  // namespace

bool ComposeThumbnailFromCoverBytes(const uint8_t* cover_bytes, size_t cover_len,
                                    uint32_t cx, HBITMAP* phbmp, std::optional<FormatKind> badge) {
  if (!cover_bytes || cover_len == 0 || cx < 8 || cx > 4096 || !phbmp) return false;
  *phbmp = nullptr;

  HRESULT com_hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool did_init = SUCCEEDED(com_hr);

  bool ok = false;
  {
    ComPtr<IWICImagingFactory> factory;
    if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                 IID_PPV_ARGS(factory.put())))) {
      std::vector<uint8_t> pixels;
      uint32_t width = 0, height = 0;
      if (DecodeBytesWithWic(factory.ptr, cover_bytes, cover_len, cx, cx, false,
                             pixels, width, height)) {
        if (badge) PaintBadge(factory.ptr, *badge, width, height, pixels);
        BITMAPINFO bmi{};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = static_cast<LONG>(width);
        bmi.bmiHeader.biHeight = -static_cast<LONG>(height);  // top-down 32bpp DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        void* bits_ptr = nullptr;
        HBITMAP hbmp = CreateDIBSection(nullptr, &bmi, DIB_RGB_COLORS, &bits_ptr, nullptr, 0);
        if (hbmp && bits_ptr) {
          std::memcpy(bits_ptr, pixels.data(), pixels.size());
          *phbmp = hbmp;
          ok = true;
        }
      }
    }
  }

  if (did_init) CoUninitialize();
  return ok;
}

bool RenderThumbnailFromReader(const kodabra_zip::ByteReader& reader, std::string_view hint_ext,
                               uint32_t cx, HBITMAP* phbmp) {
  if (!reader.read_at || reader.size == 0 || !phbmp) return false;
  *phbmp = nullptr;

  constexpr size_t kMaxFullStreamBytes = 256u * 1024u * 1024u;
  size_t head_len = static_cast<size_t>(std::min<uint64_t>(reader.size, 4096ull));
  std::vector<uint8_t> head(head_len);
  if (!reader.read_at(reader.ctx, 0, head.data(), head_len)) return false;

  std::optional<FormatKind> resolved_fmt;
  std::vector<uint8_t> cover;
  bool got_cover = false, locked = false;

  const auto ext_fmt = FormatFromExtension(hint_ext);
  const bool is_zip = head.size() >= 2 && head[0] == 'P' && head[1] == 'K';
  const bool is_rar = head.size() >= 7 && std::memcmp(head.data(), "Rar!\x1a\x07", 6) == 0;

  if (!is_zip && !is_rar && FindPdfHeaderOffset(head.data(), head.size()).has_value()) {
    resolved_fmt = FormatKind::Pdf;
    // For small documents one sequential read costs less than repeated
    // cross-apartment seeks. Stream large PDFs to bound the working set.
    constexpr uint64_t kStreamPdfThreshold = 32ull * 1024 * 1024;
    if (reader.size >= kStreamPdfThreshold && reader.read_at == StreamReadAt &&
        FindPdfHeaderOffset(head.data(), head.size()) == 0) {
      got_cover = RenderPdfStream(static_cast<IStreamReaderCtx*>(reader.ctx)->stream, cx, cover, locked);
    }
    std::vector<uint8_t> full;
    if (!locked && !got_cover && ReadWholeReader(reader, kMaxFullStreamBytes, full)) {
      got_cover = RenderPdfPage1(full.data(), full.size(), cx, cover, &locked);
    }
  } else if (!is_zip && !is_rar && head.size() > 68 &&
             (std::memcmp(head.data() + 60, "BOOKMOBI", 8) == 0 ||
              std::memcmp(head.data() + 60, "TEXtREAd", 8) == 0)) {
    resolved_fmt = FormatKind::Mobi;
    std::vector<uint8_t> full;
    if (ReadWholeReader(reader, kMaxFullStreamBytes, full)) {
      got_cover = ExtractMobiCover(full.data(), full.size(), cover);
    }
  } else if (is_rar) {
    resolved_fmt = FormatKind::Cbr;
    got_cover = ExtractCbrCoverFromReader(reader, cover);
  } else if (is_zip) {
    std::vector<kodabra_zip::ZipEntry> entries;
    const bool entries_parsed = kodabra_zip::parse_entries_reader(reader, entries);
    if (ext_fmt == FormatKind::Cbz || ext_fmt == FormatKind::Cbr) {
      resolved_fmt = ext_fmt;
      got_cover = entries_parsed && ExtractCbzCoverFromReader(reader, entries, cover);
    } else if (entries_parsed) {
      const kodabra_zip::ZipEntry* fb2_entry = nullptr;
      bool is_epub = false;
      for (const auto& e : entries) {
        if (IEquals(e.name, "META-INF/container.xml")) {
          is_epub = true;
          break;
        }
        if (IEquals(e.name, "mimetype")) {
          std::vector<uint8_t> mime;
          if (kodabra_zip::read_entry_reader(reader, e, 256, mime)) {
            std::string_view sv(reinterpret_cast<const char*>(mime.data()), mime.size());
            if (sv.starts_with("application/epub+zip")) {
              is_epub = true;
              break;
            }
          }
        }
        if (!e.is_dir && !fb2_entry && EndsWithICase(e.name, ".fb2")) {
          fb2_entry = &e;
        }
      }

      if (is_epub) {
        resolved_fmt = FormatKind::Epub;
        got_cover = ExtractEpubCoverFromReader(reader, entries, cover);
      } else if (fb2_entry) {
        resolved_fmt = FormatKind::Fb2;
        std::vector<uint8_t> xml_bytes;
        if (kodabra_zip::read_entry_reader(reader, *fb2_entry, 16u * 1024u * 1024u, xml_bytes)) {
          got_cover = ExtractFb2Cover(xml_bytes.data(), xml_bytes.size(), cover);
        }
      } else {
        resolved_fmt = FormatKind::Cbz;
        got_cover = ExtractCbzCoverFromReader(reader, entries, cover);
      }
    }
    if (!got_cover && (!resolved_fmt || resolved_fmt == FormatKind::Cbz || resolved_fmt == FormatKind::Cbr)) {
      resolved_fmt = ext_fmt == FormatKind::Cbr ? FormatKind::Cbr : FormatKind::Cbz;
      got_cover = ExtractSystemArchiveCover(reader, true, cover);
    }
  } else if (ContainsLower(std::string_view(reinterpret_cast<const char*>(head.data()), head.size()), "<fictionbook")) {
    resolved_fmt = FormatKind::Fb2;
    std::vector<uint8_t> full;
    if (ReadWholeReader(reader, 16u * 1024u * 1024u, full)) {
      got_cover = ExtractFb2Cover(full.data(), full.size(), cover);
    }
  } else {
    resolved_fmt = FormatFromExtension(hint_ext);
    if (resolved_fmt) {
      std::vector<uint8_t> full;
      switch (*resolved_fmt) {
        case FormatKind::Pdf:
          if (ReadWholeReader(reader, kMaxFullStreamBytes, full)) {
            got_cover = RenderPdfPage1(full.data(), full.size(), cx, cover, &locked);
          }
          break;
        case FormatKind::Mobi:
          if (ReadWholeReader(reader, kMaxFullStreamBytes, full)) {
            got_cover = ExtractMobiCover(full.data(), full.size(), cover);
          }
          break;
        case FormatKind::Fb2:
          if (ReadWholeReader(reader, 16u * 1024u * 1024u, full)) {
            got_cover = ExtractFb2Cover(full.data(), full.size(), cover);
          }
          break;
        case FormatKind::Cbr:
          got_cover = ExtractCbrCoverFromReader(reader, cover);
          break;
        default:
          break;
      }
    }
  }

  if (locked) return ComposeThumbnailFromCoverBytes(kLockedPdf, kLockedPdfLen, cx, phbmp);
  if (!resolved_fmt || !got_cover || cover.empty()) return false;
  return ComposeThumbnailFromCoverBytes(cover.data(), cover.size(), cx, phbmp, resolved_fmt);
}

bool RenderThumbnailFromStream(IStream* stream, uint64_t stream_size, std::string_view hint_ext,
                               uint32_t cx, HBITMAP* phbmp) {
  if (!stream || stream_size == 0 || !phbmp) return false;
  IStreamReaderCtx sctx{stream, stream_size};
  kodabra_zip::ByteReader reader{stream_size, &sctx, &StreamReadAt};
  return RenderThumbnailFromReader(reader, hint_ext, cx, phbmp);
}

bool RenderThumbnailHBitmap(const uint8_t* bytes, size_t len, std::string_view hint_ext,
                            uint32_t cx, HBITMAP* phbmp) {
  if (!bytes || len == 0 || !phbmp) return false;
  kodabra_zip::MemReaderCtx mem{bytes, len};
  return RenderThumbnailFromReader(kodabra_zip::MakeMemoryReader(mem), hint_ext, cx, phbmp);
}

}  // namespace kodabra_thumb
