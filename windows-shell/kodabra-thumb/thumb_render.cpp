#include "thumb_render.h"
#include "zip_reader.h"
#include "badges_data.h"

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
         lower.ends_with(".webp") || lower.ends_with(".gif");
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

bool FindAndReadZipEntry(const uint8_t* data, size_t size, const std::vector<kodabra_zip::ZipEntry>& entries,
                         std::string_view target, size_t max_bytes, std::vector<uint8_t>& out) {
  std::string decoded = PercentDecode(target);
  for (std::string_view cand : {target, std::string_view(decoded)}) {
    for (const auto& e : entries) {
      if (e.name == cand) {
        return kodabra_zip::read_entry(data, size, e, max_bytes, out);
      }
    }
  }
  for (const auto& e : entries) {
    if (IEquals(e.name, decoded)) {
      return kodabra_zip::read_entry(data, size, e, max_bytes, out);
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

void BadgeBytesForFormat(FormatKind fmt, const uint8_t*& out_ptr, size_t& out_len) {
  switch (fmt) {
    case FormatKind::Pdf:  out_ptr = kBadgePdf;  out_len = kBadgePdfLen;  break;
    case FormatKind::Epub: out_ptr = kBadgeEpub; out_len = kBadgeEpubLen; break;
    case FormatKind::Cbz:  out_ptr = kBadgeCbz;  out_len = kBadgeCbzLen;  break;
    case FormatKind::Mobi: out_ptr = kBadgeMobi; out_len = kBadgeMobiLen; break;
    case FormatKind::Fb2:  out_ptr = kBadgeFb2;  out_len = kBadgeFb2Len;  break;
    case FormatKind::Cbr:  out_ptr = kBadgeCbr;  out_len = kBadgeCbrLen;  break;
    case FormatKind::Md:   out_ptr = kBadgeMd;   out_len = kBadgeMdLen;   break;
  }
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

void BlendStraightColorOverPbgra(uint8_t* dst_pixel, uint8_t b, uint8_t g, uint8_t r, uint8_t a) {
  if (a == 0) return;
  uint32_t inv_a = 255u - a;
  uint32_t pb = (static_cast<uint32_t>(b) * a + 127u) / 255u;
  uint32_t pg = (static_cast<uint32_t>(g) * a + 127u) / 255u;
  uint32_t pr = (static_cast<uint32_t>(r) * a + 127u) / 255u;
  dst_pixel[0] = static_cast<uint8_t>(std::min(255u, pb + (static_cast<uint32_t>(dst_pixel[0]) * inv_a + 127u) / 255u));
  dst_pixel[1] = static_cast<uint8_t>(std::min(255u, pg + (static_cast<uint32_t>(dst_pixel[1]) * inv_a + 127u) / 255u));
  dst_pixel[2] = static_cast<uint8_t>(std::min(255u, pr + (static_cast<uint32_t>(dst_pixel[2]) * inv_a + 127u) / 255u));
  dst_pixel[3] = static_cast<uint8_t>(std::min(255u, a + (static_cast<uint32_t>(dst_pixel[3]) * inv_a + 127u) / 255u));
}

void BlendPbgraOverPbgra(uint8_t* dst_pixel, const uint8_t* src_pixel) {
  uint32_t sa = src_pixel[3];
  if (sa == 0) return;
  if (sa == 255) {
    std::memcpy(dst_pixel, src_pixel, 4);
    return;
  }
  uint32_t inv_a = 255u - sa;
  dst_pixel[0] = static_cast<uint8_t>(std::min(255u, src_pixel[0] + (static_cast<uint32_t>(dst_pixel[0]) * inv_a + 127u) / 255u));
  dst_pixel[1] = static_cast<uint8_t>(std::min(255u, src_pixel[1] + (static_cast<uint32_t>(dst_pixel[1]) * inv_a + 127u) / 255u));
  dst_pixel[2] = static_cast<uint8_t>(std::min(255u, src_pixel[2] + (static_cast<uint32_t>(dst_pixel[2]) * inv_a + 127u) / 255u));
  dst_pixel[3] = static_cast<uint8_t>(std::min(255u, sa + (static_cast<uint32_t>(dst_pixel[3]) * inv_a + 127u) / 255u));
}

}  // namespace

std::optional<FormatKind> FormatFromExtension(std::string_view ext) {
  if (!ext.empty() && ext.front() == '.') ext.remove_prefix(1);
  std::string lower = ToLowerAscii(ext);
  if (lower == "pdf") return FormatKind::Pdf;
  if (lower == "epub") return FormatKind::Epub;
  if (lower == "cbz") return FormatKind::Cbz;
  if (lower == "mobi" || lower == "prc" || lower == "azw") return FormatKind::Mobi;
  if (lower == "fb2") return FormatKind::Fb2;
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
      }
    }
    if (auto ext = FormatFromExtension(hint_ext)) return ext;
    return FormatKind::Cbz;
  }
  return FormatFromExtension(hint_ext);
}

bool ExtractEpubCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  std::vector<kodabra_zip::ZipEntry> entries;
  if (!kodabra_zip::parse_entries(bytes, len, entries)) return false;

  std::vector<uint8_t> container_bytes;
  if (FindAndReadZipEntry(bytes, len, entries, "META-INF/container.xml", kMaxXmlBytes, container_bytes)) {
    std::string_view container(reinterpret_cast<const char*>(container_bytes.data()), container_bytes.size());
    if (auto opf_rel = ExtractXmlAttr(container, "full-path")) {
      std::string opf_dir;
      size_t slash = opf_rel->rfind('/');
      if (slash != std::string::npos) opf_dir = opf_rel->substr(0, slash);

      std::vector<uint8_t> opf_bytes;
      if (FindAndReadZipEntry(bytes, len, entries, *opf_rel, kMaxXmlBytes, opf_bytes)) {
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
              if (FindAndReadZipEntry(bytes, len, entries, rel_path, kMaxImageBytes, out_img) && !out_img.empty()) {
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
    if (!e.is_dir && !e.name.starts_with("__MACOSX/") && IsRasterImagePath(e.name)) {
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
    if (kodabra_zip::read_entry(bytes, len, *e, kMaxImageBytes, out_img) && !out_img.empty()) {
      return true;
    }
  }
  return false;
}

bool ExtractCbzCover(const uint8_t* bytes, size_t len, std::vector<uint8_t>& out_img) {
  out_img.clear();
  std::vector<kodabra_zip::ZipEntry> entries;
  if (!kodabra_zip::parse_entries(bytes, len, entries)) return false;

  std::vector<const kodabra_zip::ZipEntry*> imgs;
  for (const auto& e : entries) {
    if (!e.is_dir && !e.name.starts_with("__MACOSX/") && IsRasterImagePath(e.name)) {
      imgs.push_back(&e);
    }
  }
  std::sort(imgs.begin(), imgs.end(), [](const kodabra_zip::ZipEntry* a, const kodabra_zip::ZipEntry* b) {
    return NaturalCompare(a->name, b->name) < 0;
  });

  size_t limit = std::min<size_t>(4, imgs.size());
  for (size_t i = 0; i < limit; ++i) {
    if (kodabra_zip::read_entry(bytes, len, *imgs[i], kMaxImageBytes, out_img) && !out_img.empty()) {
      return true;
    }
  }
  return false;
}

bool RenderPdfPage1(const uint8_t* bytes, size_t len, uint32_t max_size, std::vector<uint8_t>& out_png) {
  out_png.clear();
  auto header_off = FindPdfHeaderOffset(bytes, len);
  if (!header_off) return false;
  const uint8_t* pdf_start = bytes + *header_off;
  const uint8_t* pdf_end = bytes + len;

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

      InMemoryRandomAccessStream mem;
      {
        auto out_stream = mem.GetOutputStreamAt(0);
        DataWriter writer(out_stream);
        writer.WriteBytes(winrt::array_view<const uint8_t>(pdf_start, pdf_end));
        writer.StoreAsync().get();
        writer.FlushAsync().get();
        writer.DetachStream();
      }
      mem.Seek(0);

      auto doc = PdfDocument::LoadFromStreamAsync(mem).get();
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
  worker.join();
  return ok;
}

bool ComposeThumbnailFromCoverBytes(const uint8_t* cover_bytes, size_t cover_len, FormatKind format,
                                    uint32_t cx, HBITMAP* phbmp) {
  if (!cover_bytes || cover_len == 0 || !phbmp) return false;
  *phbmp = nullptr;

  HRESULT com_hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool did_init = SUCCEEDED(com_hr);

  bool ok = false;
  {
    ComPtr<IWICImagingFactory> factory;
    if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
                                 IID_PPV_ARGS(factory.put())))) {
      uint32_t safe_cx = std::max(16u, cx);
      uint32_t max_doc = std::max(16u, safe_cx > 3 ? safe_cx - 3 : safe_cx);

      std::vector<uint8_t> doc_pixels;
      uint32_t doc_w = 0, doc_h = 0;
      if (DecodeBytesWithWic(factory.ptr, cover_bytes, cover_len, max_doc, max_doc, false,
                             doc_pixels, doc_w, doc_h)) {
        // Subtle 1px dark border around cover card
        for (uint32_t x = 0; x < doc_w; ++x) {
          BlendStraightColorOverPbgra(&doc_pixels[x * 4], 0, 0, 0, 42);
          if (doc_h > 1) {
            BlendStraightColorOverPbgra(&doc_pixels[(static_cast<size_t>(doc_h - 1) * doc_w + x) * 4], 0, 0, 0, 42);
          }
        }
        for (uint32_t y = 1; y + 1 < doc_h; ++y) {
          BlendStraightColorOverPbgra(&doc_pixels[(static_cast<size_t>(y) * doc_w) * 4], 0, 0, 0, 42);
          if (doc_w > 1) {
            BlendStraightColorOverPbgra(&doc_pixels[(static_cast<size_t>(y) * doc_w + (doc_w - 1)) * 4], 0, 0, 0, 42);
          }
        }

        uint32_t badge_side = static_cast<uint32_t>(std::clamp(std::lround(safe_cx * 0.34), 14L, 96L));
        badge_side = std::min(badge_side, safe_cx);

        uint32_t cw = std::max(doc_w, badge_side);
        uint32_t ch = std::max(doc_h, badge_side);
        std::vector<uint8_t> canvas(static_cast<size_t>(cw) * ch * 4, 0);

        // Copy resized document card into top-left of canvas
        for (uint32_t y = 0; y < doc_h; ++y) {
          std::memcpy(&canvas[(static_cast<size_t>(y) * cw) * 4],
                      &doc_pixels[(static_cast<size_t>(y) * doc_w) * 4],
                      static_cast<size_t>(doc_w) * 4);
        }

        // Composite bottom-right format badge with soft shadow
        const uint8_t* badge_png = nullptr;
        size_t badge_png_len = 0;
        BadgeBytesForFormat(format, badge_png, badge_png_len);
        std::vector<uint8_t> badge_pixels;
        uint32_t bw = 0, bh = 0;
        if (badge_png && DecodeBytesWithWic(factory.ptr, badge_png, badge_png_len,
                                            badge_side, badge_side, true, badge_pixels, bw, bh)) {
          uint32_t bx = cw - bw;
          uint32_t by = ch - bh;
          for (uint32_t sy = 0; sy < bh; ++sy) {
            for (uint32_t sx = 0; sx < bw; ++sx) {
              uint8_t a = badge_pixels[(static_cast<size_t>(sy) * bw + sx) * 4 + 3];
              if (a > 24) {
                uint32_t tx = bx + sx + 1;
                uint32_t ty = by + sy + 2;
                if (tx < cw && ty < ch) {
                  uint8_t sh_alpha = static_cast<uint8_t>((static_cast<uint32_t>(a) * 70u) / 255u);
                  BlendStraightColorOverPbgra(&canvas[(static_cast<size_t>(ty) * cw + tx) * 4], 0, 0, 0, sh_alpha);
                }
              }
            }
          }
          for (uint32_t sy = 0; sy < bh; ++sy) {
            for (uint32_t sx = 0; sx < bw; ++sx) {
              const uint8_t* sp = &badge_pixels[(static_cast<size_t>(sy) * bw + sx) * 4];
              uint8_t* dp = &canvas[(static_cast<size_t>(by + sy) * cw + (bx + sx)) * 4];
              BlendPbgraOverPbgra(dp, sp);
            }
          }
        }

        BITMAPINFO bmi{};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = static_cast<LONG>(cw);
        bmi.bmiHeader.biHeight = -static_cast<LONG>(ch);  // top-down 32bpp DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        void* bits_ptr = nullptr;
        HBITMAP hbmp = CreateDIBSection(nullptr, &bmi, DIB_RGB_COLORS, &bits_ptr, nullptr, 0);
        if (hbmp && bits_ptr) {
          std::memcpy(bits_ptr, canvas.data(), canvas.size());
          *phbmp = hbmp;
          ok = true;
        }
      }
    }
  }

  if (did_init) CoUninitialize();
  return ok;
}

bool RenderThumbnailHBitmap(const uint8_t* bytes, size_t len, std::string_view hint_ext,
                            uint32_t cx, HBITMAP* phbmp) {
  auto fmt = DetectFormat(bytes, len, hint_ext);
  if (!fmt) return false;

  std::vector<uint8_t> cover;
  bool got_cover = false;
  switch (*fmt) {
    case FormatKind::Pdf:  got_cover = RenderPdfPage1(bytes, len, cx, cover); break;
    case FormatKind::Epub: got_cover = ExtractEpubCover(bytes, len, cover); break;
    case FormatKind::Cbz:  got_cover = ExtractCbzCover(bytes, len, cover); break;
    default: break;
  }
  if (!got_cover || cover.empty()) return false;
  return ComposeThumbnailFromCoverBytes(cover.data(), cover.size(), *fmt, cx, phbmp);
}

}  // namespace kodabra_thumb
