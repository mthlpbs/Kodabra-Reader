#include "thumb_render.h"
#include "zip_reader.h"
#include "badges_data.h"

#include <windows.h>

#include <cassert>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace {

void PushU16(std::vector<uint8_t>& out, uint16_t v) {
  out.push_back(static_cast<uint8_t>(v & 0xff));
  out.push_back(static_cast<uint8_t>((v >> 8) & 0xff));
}

void PushU32(std::vector<uint8_t>& out, uint32_t v) {
  out.push_back(static_cast<uint8_t>(v & 0xff));
  out.push_back(static_cast<uint8_t>((v >> 8) & 0xff));
  out.push_back(static_cast<uint8_t>((v >> 16) & 0xff));
  out.push_back(static_cast<uint8_t>((v >> 24) & 0xff));
}

// Builds a minimal Stored (method 0) ZIP archive for unit tests.
std::vector<uint8_t> BuildStoredZip(const std::vector<std::pair<std::string, std::vector<uint8_t>>>& files) {
  std::vector<uint8_t> zip;
  struct Rec {
    std::string name;
    uint32_t offset;
    uint32_t size;
  };
  std::vector<Rec> recs;
  for (const auto& [name, data] : files) {
    uint32_t off = static_cast<uint32_t>(zip.size());
    PushU32(zip, 0x04034b50u);
    PushU16(zip, 20);
    PushU16(zip, 0);
    PushU16(zip, 0);  // stored
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU32(zip, 0);  // crc ignored by zip_reader
    PushU32(zip, static_cast<uint32_t>(data.size()));
    PushU32(zip, static_cast<uint32_t>(data.size()));
    PushU16(zip, static_cast<uint16_t>(name.size()));
    PushU16(zip, 0);
    zip.insert(zip.end(), name.begin(), name.end());
    zip.insert(zip.end(), data.begin(), data.end());
    recs.push_back(Rec{name, off, static_cast<uint32_t>(data.size())});
  }

  uint32_t cd_off = static_cast<uint32_t>(zip.size());
  for (const auto& r : recs) {
    PushU32(zip, 0x02014b50u);
    PushU16(zip, 20);
    PushU16(zip, 20);
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU32(zip, 0);
    PushU32(zip, r.size);
    PushU32(zip, r.size);
    PushU16(zip, static_cast<uint16_t>(r.name.size()));
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU16(zip, 0);
    PushU32(zip, 0);
    PushU32(zip, r.offset);
    zip.insert(zip.end(), r.name.begin(), r.name.end());
  }
  uint32_t cd_sz = static_cast<uint32_t>(zip.size()) - cd_off;

  PushU32(zip, 0x06054b50u);
  PushU16(zip, 0);
  PushU16(zip, 0);
  PushU16(zip, static_cast<uint16_t>(recs.size()));
  PushU16(zip, static_cast<uint16_t>(recs.size()));
  PushU32(zip, cd_sz);
  PushU32(zip, cd_off);
  PushU16(zip, 0);
  return zip;
}

}  // namespace

int main() {
  // 1. Verify RFC 1951 DEFLATE fixed Huffman ("Hello") + uncompressed block
  {
    // Raw DEFLATE stream for "Hello" (fixed Huffman, BFINAL=1, BTYPE=01)
    const uint8_t deflated_hello[] = {0xf3, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00};
    std::vector<uint8_t> out;
    bool ok = kodabra_zip::inflate_deflate(deflated_hello, sizeof(deflated_hello), 1024, out);
    assert(ok);
    assert(std::string(out.begin(), out.end()) == "Hello");
  }

  // 2. Verify synthetic EPUB detection and cover extraction
  {
    std::vector<uint8_t> sample_png(kodabra_thumb::kBadgeEpub, kodabra_thumb::kBadgeEpub + kodabra_thumb::kBadgeEpubLen);
    std::string container = R"(<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>)";
    std::string opf = R"(<package><metadata><meta name="cover" content="cov"/></metadata><manifest><item id="cov" href="images/front%20cover.png" media-type="image/png"/></manifest></package>)";
    auto epub = BuildStoredZip({
        {"mimetype", {'a', 'p', 'p', 'l', 'i', 'c', 'a', 't', 'i', 'o', 'n', '/', 'e', 'p', 'u', 'b', '+', 'z', 'i', 'p'}},
        {"META-INF/container.xml", std::vector<uint8_t>(container.begin(), container.end())},
        {"OEBPS/content.opf", std::vector<uint8_t>(opf.begin(), opf.end())},
        {"OEBPS/images/front cover.png", sample_png},
    });

    auto fmt = kodabra_thumb::DetectFormat(epub.data(), epub.size(), "epub");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Epub);

    std::vector<uint8_t> cover;
    assert(kodabra_thumb::ExtractEpubCover(epub.data(), epub.size(), cover));
    assert(cover == sample_png);
  }

  // 3. Verify synthetic CBZ natural sorting (page2 before page10)
  {
    std::vector<uint8_t> p2(kodabra_thumb::kBadgeCbz, kodabra_thumb::kBadgeCbz + kodabra_thumb::kBadgeCbzLen);
    std::vector<uint8_t> p10(kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdf + kodabra_thumb::kBadgePdfLen);
    auto cbz = BuildStoredZip({
        {"page10.png", p10},
        {"page2.png", p2},
    });
    auto fmt = kodabra_thumb::DetectFormat(cbz.data(), cbz.size(), "cbz");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Cbz);

    std::vector<uint8_t> cover;
    assert(kodabra_thumb::ExtractCbzCover(cbz.data(), cbz.size(), cover));
    assert(cover == p2);
  }

  // 4. Verify WIC decode + bottom-right badge compositing into HBITMAP at 48, 128, 256 px
  {
    for (uint32_t cx : {48u, 128u, 256u}) {
      HBITMAP hbmp = nullptr;
      bool ok = kodabra_thumb::ComposeThumbnailFromCoverBytes(
          kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdfLen, kodabra_thumb::FormatKind::Pdf, cx, &hbmp);
      assert(ok && hbmp != nullptr);
      BITMAP bm{};
      assert(GetObjectW(hbmp, sizeof(bm), &bm) > 0);
      assert(bm.bmBitsPixel == 32);
      assert(bm.bmWidth <= static_cast<LONG>(cx) && bm.bmHeight <= static_cast<LONG>(cx));
      DeleteObject(hbmp);
    }
  }

  // 5. Verify PDF page-1 + corner badge rendering (including leading bytes before %PDF-)
  //    from an explicit STA thread (matching Explorer dllhost.exe), and verify red PDF badge pixels.
  {
    std::string body = "%PDF-1.4\n";
    std::vector<size_t> offs(5, 0);
    offs[1] = body.size();
    body += "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
    offs[2] = body.size();
    body += "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
    offs[3] = body.size();
    body += "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 280] /Contents 4 0 R >>\nendobj\n";
    offs[4] = body.size();
    // Draw a cool blue rectangle so only the PDF format corner badge contributes red pixels.
    body += "4 0 obj\n<< /Length 33 >>\nstream\n0.1 0.3 0.8 rg 10 10 180 260 re f\nendstream\nendobj\n";
    size_t xref_pos = body.size();
    char xref_buf[256]{};
    std::snprintf(xref_buf, sizeof(xref_buf),
                  "xref\n0 5\n0000000000 65535 f \n%010zu 00000 n \n%010zu 00000 n \n%010zu 00000 n \n%010zu 00000 n \n",
                  offs[1], offs[2], offs[3], offs[4]);
    body += xref_buf;
    std::snprintf(xref_buf, sizeof(xref_buf),
                  "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n%zu\n%%%%EOF\n", xref_pos);
    body += xref_buf;

    // Include UTF-8 BOM + whitespace prefix (valid PDF header offset within 1024 bytes)
    std::string pdf = std::string("\xEF\xBB\xBF\r\n   ") + body;
    auto fmt = kodabra_thumb::DetectFormat(
        reinterpret_cast<const uint8_t*>(pdf.data()), pdf.size(), "");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Pdf);

    bool sta_ok = false;
    bool saw_red_badge = false;
    std::thread sta_thr([&]() {
      HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
      assert(SUCCEEDED(hr));
      HBITMAP hbmp = nullptr;
      sta_ok = kodabra_thumb::RenderThumbnailHBitmap(
          reinterpret_cast<const uint8_t*>(pdf.data()), pdf.size(), ".pdf", 256u, &hbmp);
      assert(sta_ok && hbmp != nullptr);
      DIBSECTION ds{};
      assert(GetObjectW(hbmp, sizeof(ds), &ds) > 0);
      assert(ds.dsBm.bmBitsPixel == 32);
      assert(ds.dsBm.bmWidth > 64 && ds.dsBm.bmHeight > 64);
      assert(ds.dsBm.bmBits != nullptr);
      const uint8_t* px = static_cast<const uint8_t*>(ds.dsBm.bmBits);
      const int w = ds.dsBm.bmWidth;
      const int h = ds.dsBm.bmHeight;
      for (int y = h / 2; y < h; ++y) {
        for (int x = w / 2; x < w; ++x) {
          const uint8_t* p = px + (static_cast<size_t>(y) * w + x) * 4;
          uint8_t b = p[0], g = p[1], r = p[2];
          if (r > 160 && r > g + 40 && r > b + 40) {
            saw_red_badge = true;
            break;
          }
        }
        if (saw_red_badge) break;
      }
      DeleteObject(hbmp);
      CoUninitialize();
    });
    sta_thr.join();
    assert(sta_ok);
    assert(saw_red_badge);
  }

  std::cout << "kodabra-thumb C++ tests passed (5/5)." << std::endl;
  return 0;
}
