#include "thumb_render.h"
#include "zip_reader.h"
#include "badges_data.h"

#include <windows.h>
#include <shlwapi.h>

#include <algorithm>
#include <atomic>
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

void PushU64(std::vector<uint8_t>& out, uint64_t v) {
  for (int i = 0; i < 8; ++i) {
    out.push_back(static_cast<uint8_t>((v >> (i * 8)) & 0xff));
  }
}

void PushVint(std::vector<uint8_t>& out, uint64_t v) {
  do {
    uint8_t b = static_cast<uint8_t>(v & 0x7fu);
    v >>= 7;
    if (v != 0) b |= 0x80u;
    out.push_back(b);
  } while (v != 0);
}

class SparseMockStream final : public IStream {
 public:
  SparseMockStream(uint64_t total_size, std::vector<uint8_t> head, std::vector<uint8_t> tail, uint64_t tail_off)
      : total_size_(total_size), head_(std::move(head)), tail_(std::move(tail)), tail_off_(tail_off) {}

  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_IStream) || IsEqualIID(riid, IID_ISequentialStream)) {
      *ppv = static_cast<IStream*>(this);
      AddRef();
      return S_OK;
    }
    return E_NOINTERFACE;
  }
  IFACEMETHODIMP_(ULONG) AddRef() override { return refs_.fetch_add(1) + 1; }
  IFACEMETHODIMP_(ULONG) Release() override {
    ULONG next = refs_.fetch_sub(1) - 1;
    if (next == 0) delete this;
    return next;
  }
  IFACEMETHODIMP Read(void* pv, ULONG cb, ULONG* pcbRead) override {
    if (pcbRead) *pcbRead = 0;
    if (!pv) return STG_E_INVALIDPOINTER;
    if (pos_ >= total_size_ || cb == 0) return S_FALSE;
    ULONG avail = static_cast<ULONG>(std::min<uint64_t>(cb, total_size_ - pos_));
    uint8_t* dst = static_cast<uint8_t*>(pv);
    for (ULONG i = 0; i < avail; ++i) {
      uint64_t cur = pos_ + i;
      if (cur < head_.size()) dst[i] = head_[static_cast<size_t>(cur)];
      else if (cur >= tail_off_ && cur - tail_off_ < tail_.size()) dst[i] = tail_[static_cast<size_t>(cur - tail_off_)];
      else dst[i] = 0;
    }
    pos_ += avail;
    bytes_read_ += avail;
    if (pcbRead) *pcbRead = avail;
    return S_OK;
  }
  IFACEMETHODIMP Write(const void*, ULONG, ULONG*) override { return E_NOTIMPL; }
  IFACEMETHODIMP Seek(LARGE_INTEGER dlibMove, DWORD dwOrigin, ULARGE_INTEGER* plibNewPosition) override {
    int64_t next = 0;
    if (dwOrigin == STREAM_SEEK_SET) next = dlibMove.QuadPart;
    else if (dwOrigin == STREAM_SEEK_CUR) next = static_cast<int64_t>(pos_) + dlibMove.QuadPart;
    else if (dwOrigin == STREAM_SEEK_END) next = static_cast<int64_t>(total_size_) + dlibMove.QuadPart;
    else return STG_E_INVALIDFUNCTION;
    if (next < 0) return STG_E_INVALIDFUNCTION;
    pos_ = static_cast<uint64_t>(next);
    if (plibNewPosition) plibNewPosition->QuadPart = pos_;
    return S_OK;
  }
  IFACEMETHODIMP SetSize(ULARGE_INTEGER) override { return E_NOTIMPL; }
  IFACEMETHODIMP CopyTo(IStream*, ULARGE_INTEGER, ULARGE_INTEGER*, ULARGE_INTEGER*) override { return E_NOTIMPL; }
  IFACEMETHODIMP Commit(DWORD) override { return E_NOTIMPL; }
  IFACEMETHODIMP Revert() override { return E_NOTIMPL; }
  IFACEMETHODIMP LockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }
  IFACEMETHODIMP UnlockRegion(ULARGE_INTEGER, ULARGE_INTEGER, DWORD) override { return E_NOTIMPL; }
  IFACEMETHODIMP Stat(STATSTG* pstatstg, DWORD) override {
    if (!pstatstg) return E_POINTER;
    std::memset(pstatstg, 0, sizeof(*pstatstg));
    pstatstg->cbSize.QuadPart = total_size_;
    return S_OK;
  }
  IFACEMETHODIMP Clone(IStream**) override { return E_NOTIMPL; }

  uint64_t bytes_read() const { return bytes_read_; }

 private:
  std::atomic<ULONG> refs_{1};
  uint64_t total_size_;
  std::vector<uint8_t> head_;
  std::vector<uint8_t> tail_;
  uint64_t tail_off_;
  uint64_t pos_ = 0;
  uint64_t bytes_read_ = 0;
};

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

  // 4. Verify WIC decode into HBITMAP at 48, 128, 256 px
  {
    for (uint32_t cx : {48u, 128u, 256u}) {
      HBITMAP hbmp = nullptr;
      bool ok = kodabra_thumb::ComposeThumbnailFromCoverBytes(
          kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdfLen, cx, &hbmp);
      assert(ok && hbmp != nullptr);
      BITMAP bm{};
      assert(GetObjectW(hbmp, sizeof(bm), &bm) > 0);
      assert(bm.bmBitsPixel == 32);
      assert(bm.bmWidth <= static_cast<LONG>(cx) && bm.bmHeight <= static_cast<LONG>(cx));
      DeleteObject(hbmp);
    }
  }

  // 5. Verify PDF page-1 rendering (including leading bytes before %PDF-)
  //    from an explicit STA thread (matching Explorer dllhost.exe), and verify only the upper-left quadrant carries the format badge.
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
    // Draw a cool blue rectangle to distinguish the page from a red format badge.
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
      // The reader uses an upper-left format badge.
      bool saw_top_left_red = false;
      for (int y = 0; y < h / 4; ++y) {
        for (int x = 0; x < w / 4; ++x) {
          const uint8_t* p = px + (static_cast<size_t>(y) * w + x) * 4;
          if (p[2] > 160 && p[2] > p[1] + 40 && p[2] > p[0] + 40) saw_top_left_red = true;
        }
      }
      assert(saw_top_left_red);
      DeleteObject(hbmp);
      auto* stream = SHCreateMemStream(reinterpret_cast<const BYTE*>(body.data()), static_cast<UINT>(body.size()));
      assert(stream);
      for (uint32_t side : {32u, 40u, 48u, 128u}) {
        assert(kodabra_thumb::RenderThumbnailFromStream(stream, body.size(), ".pdf", side, &hbmp));
        assert(GetObjectW(hbmp, sizeof(ds), &ds) > 0);
        assert(std::max(ds.dsBm.bmWidth, ds.dsBm.bmHeight) == side);
        const auto* data = static_cast<const uint8_t*>(ds.dsBm.bmBits);
        int red = 0;
        for (int y = 0; y < ds.dsBm.bmHeight / 2; ++y)
          for (int x = 0; x < ds.dsBm.bmWidth / 2; ++x) {
            const auto* pixel = data + 4 * (y * ds.dsBm.bmWidth + x);
            if (pixel[2] > pixel[1] + 40 && pixel[2] > pixel[0] + 40) ++red;
          }
        assert(red >= 40);
        DeleteObject(hbmp);
      }
      stream->Release();
      // A valid PDF with a large comment before its xref exercises the
      // seekable stream path with correct offsets and no enormous test asset.
      std::string large = body.substr(0, xref_pos);
      large += "%";
      large.append(32u * 1024u * 1024u, ' ');
      large += "\n";
      const size_t new_xref = large.size();
      large += body.substr(xref_pos, body.find("startxref", xref_pos) - xref_pos);
      large += "startxref\n" + std::to_string(new_xref) + "\n%%EOF\n";
      stream = SHCreateMemStream(reinterpret_cast<const BYTE*>(large.data()), static_cast<UINT>(large.size()));
      assert(stream);
      assert(kodabra_thumb::RenderThumbnailFromStream(stream, large.size(), ".pdf", 48u, &hbmp));
      DeleteObject(hbmp);
      stream->Release();
      CoUninitialize();
    });
    sta_thr.join();
    assert(sta_ok);
    assert(!saw_red_badge);
  }

  // 6. Verify MOBI cover extraction (PalmDB + EXTH 201) + thumbnail composition
  {
    std::vector<uint8_t> r0(0x84 + 28, 0);
    std::memcpy(&r0[16], "MOBI", 4);
    auto set_be32 = [&](std::vector<uint8_t>& buf, size_t off, uint32_t v) {
      buf[off] = static_cast<uint8_t>((v >> 24) & 0xff);
      buf[off + 1] = static_cast<uint8_t>((v >> 16) & 0xff);
      buf[off + 2] = static_cast<uint8_t>((v >> 8) & 0xff);
      buf[off + 3] = static_cast<uint8_t>(v & 0xff);
    };
    set_be32(r0, 20, 0x84 - 16);
    set_be32(r0, 0x6c, 1);
    set_be32(r0, 0x80, 0x40);
    std::memcpy(&r0[0x84], "EXTH", 4);
    set_be32(r0, 0x84 + 4, 24);
    set_be32(r0, 0x84 + 8, 1);
    set_be32(r0, 0x84 + 12, 201);
    set_be32(r0, 0x84 + 16, 12);
    set_be32(r0, 0x84 + 20, 1);

    std::vector<uint8_t> r1(16, 0);
    std::vector<uint8_t> r2(kodabra_thumb::kBadgeMobi, kodabra_thumb::kBadgeMobi + kodabra_thumb::kBadgeMobiLen);
    uint32_t hdr_len = 78 + 3 * 8;
    std::vector<uint8_t> mobi(hdr_len + r0.size() + r1.size() + r2.size(), 0);
    mobi[76] = 0; mobi[77] = 3;
    set_be32(mobi, 78, hdr_len);
    set_be32(mobi, 86, hdr_len + static_cast<uint32_t>(r0.size()));
    set_be32(mobi, 94, hdr_len + static_cast<uint32_t>(r0.size() + r1.size()));
    std::memcpy(&mobi[hdr_len], r0.data(), r0.size());
    std::memcpy(&mobi[hdr_len + r0.size()], r1.data(), r1.size());
    std::memcpy(&mobi[hdr_len + r0.size() + r1.size()], r2.data(), r2.size());

    auto fmt = kodabra_thumb::DetectFormat(mobi.data(), mobi.size(), ".mobi");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Mobi);
    std::vector<uint8_t> cov;
    assert(kodabra_thumb::ExtractMobiCover(mobi.data(), mobi.size(), cov));
    assert(cov == r2);
    HBITMAP hbmp = nullptr;
    assert(kodabra_thumb::RenderThumbnailHBitmap(mobi.data(), mobi.size(), ".mobi", 128u, &hbmp) && hbmp);
    DeleteObject(hbmp);
  }

  // 7. Verify FB2 cover extraction (XML <coverpage> + Base64 <binary>) + thumbnail composition
  {
    const char* b64_enc_tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string b64;
    const uint8_t* raw = kodabra_thumb::kBadgeFb2;
    size_t rlen = kodabra_thumb::kBadgeFb2Len;
    for (size_t i = 0; i < rlen; i += 3) {
      uint32_t n = static_cast<uint32_t>(raw[i]) << 16;
      if (i + 1 < rlen) n |= static_cast<uint32_t>(raw[i + 1]) << 8;
      if (i + 2 < rlen) n |= static_cast<uint32_t>(raw[i + 2]);
      b64.push_back(b64_enc_tbl[(n >> 18) & 63]);
      b64.push_back(b64_enc_tbl[(n >> 12) & 63]);
      b64.push_back(i + 1 < rlen ? b64_enc_tbl[(n >> 6) & 63] : '=');
      b64.push_back(i + 2 < rlen ? b64_enc_tbl[n & 63] : '=');
    }
    std::string fb2 = "<FictionBook><description><title-info><coverpage><image l:href=\"#cov.png\"/></coverpage></title-info></description><binary id=\"cov.png\" content-type=\"image/png\">" + b64 + "</binary></FictionBook>";
    auto fmt = kodabra_thumb::DetectFormat(reinterpret_cast<const uint8_t*>(fb2.data()), fb2.size(), ".fb2");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Fb2);
    std::vector<uint8_t> cov;
    assert(kodabra_thumb::ExtractFb2Cover(reinterpret_cast<const uint8_t*>(fb2.data()), fb2.size(), cov));
    assert(cov.size() == rlen && std::memcmp(cov.data(), raw, rlen) == 0);
    HBITMAP hbmp = nullptr;
    assert(kodabra_thumb::RenderThumbnailHBitmap(reinterpret_cast<const uint8_t*>(fb2.data()), fb2.size(), ".fb2", 128u, &hbmp) && hbmp);
    DeleteObject(hbmp);
  }

  // 8. Verify CBR cover extraction (RAR4 STORE + natural sort) + thumbnail composition
  {
    auto mk_rar_block = [](const std::string& name, const uint8_t* data, size_t dlen) {
      uint16_t hsz = static_cast<uint16_t>(32 + name.size());
      std::vector<uint8_t> b(hsz + dlen, 0);
      b[2] = 0x74;
      b[3] = 0x00; b[4] = 0x80;
      b[5] = static_cast<uint8_t>(hsz & 0xff); b[6] = static_cast<uint8_t>((hsz >> 8) & 0xff);
      b[7] = static_cast<uint8_t>(dlen & 0xff); b[8] = static_cast<uint8_t>((dlen >> 8) & 0xff);
      b[9] = static_cast<uint8_t>((dlen >> 16) & 0xff); b[10] = static_cast<uint8_t>((dlen >> 24) & 0xff);
      b[11] = b[7]; b[12] = b[8]; b[13] = b[9]; b[14] = b[10];
      b[25] = 0x30;
      uint16_t ns = static_cast<uint16_t>(name.size());
      b[26] = static_cast<uint8_t>(ns & 0xff); b[27] = static_cast<uint8_t>((ns >> 8) & 0xff);
      std::memcpy(&b[32], name.data(), ns);
      std::memcpy(&b[hsz], data, dlen);
      return b;
    };
    const uint8_t sig[] = {0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00};
    auto b1 = mk_rar_block("page10.png", kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdfLen);
    auto b2 = mk_rar_block("page2.png", kodabra_thumb::kBadgeCbr, kodabra_thumb::kBadgeCbrLen);
    std::vector<uint8_t> cbr(sig, sig + sizeof(sig));
    cbr.insert(cbr.end(), b1.begin(), b1.end());
    cbr.insert(cbr.end(), b2.begin(), b2.end());

    auto fmt = kodabra_thumb::DetectFormat(cbr.data(), cbr.size(), ".cbr");
    assert(fmt.has_value() && *fmt == kodabra_thumb::FormatKind::Cbr);
    std::vector<uint8_t> cov;
    assert(kodabra_thumb::ExtractCbrCover(cbr.data(), cbr.size(), cov));
    assert(cov.size() == kodabra_thumb::kBadgeCbrLen && std::memcmp(cov.data(), kodabra_thumb::kBadgeCbr, kodabra_thumb::kBadgeCbrLen) == 0);
    HBITMAP hbmp = nullptr;
    assert(kodabra_thumb::RenderThumbnailHBitmap(cbr.data(), cbr.size(), ".cbr", 128u, &hbmp) && hbmp);
    DeleteObject(hbmp);
  }

  // 9. Verify CBZ AppleDouble & __MACOSX filtering + RenderThumbnailFromStream (SHCreateMemStream)
  {
    std::vector<uint8_t> junk{0x00, 0x05, 0x16, 0x07, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88};
    std::vector<uint8_t> p2(kodabra_thumb::kBadgeCbz, kodabra_thumb::kBadgeCbz + kodabra_thumb::kBadgeCbzLen);
    std::vector<uint8_t> p10(kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdf + kodabra_thumb::kBadgePdfLen);
    auto cbz = BuildStoredZip({
        {"._001.png", junk},
        {"__MACOSX/001.png", junk},
        {"page10.png", p10},
        {"page2.png", p2},
    });
    std::vector<uint8_t> cov;
    assert(kodabra_thumb::ExtractCbzCover(cbz.data(), cbz.size(), cov));
    assert(cov == p2);

    IStream* mem_stream = SHCreateMemStream(cbz.data(), static_cast<UINT>(cbz.size()));
    assert(mem_stream != nullptr);
    HBITMAP hbmp = nullptr;
    assert(kodabra_thumb::RenderThumbnailFromStream(mem_stream, cbz.size(), ".cbz", 256u, &hbmp) && hbmp);
    DeleteObject(hbmp);
    mem_stream->Release();
  }

  // 10. Verify >300 MB sparse ZIP64 CBZ renders via IStream without reading full archive
  {
    std::vector<uint8_t> cover_png(kodabra_thumb::kBadgeCbz, kodabra_thumb::kBadgeCbz + kodabra_thumb::kBadgeCbzLen);
    std::string cov_name = "001_cover.png";
    std::vector<uint8_t> head;
    PushU32(head, 0x04034b50u);
    PushU16(head, 45);
    PushU16(head, 0);
    PushU16(head, 0);  // stored
    PushU16(head, 0);
    PushU16(head, 0);
    PushU32(head, 0);
    PushU32(head, static_cast<uint32_t>(cover_png.size()));
    PushU32(head, static_cast<uint32_t>(cover_png.size()));
    PushU16(head, static_cast<uint16_t>(cov_name.size()));
    PushU16(head, 0);
    head.insert(head.end(), cov_name.begin(), cov_name.end());
    head.insert(head.end(), cover_png.begin(), cover_png.end());

    // Simulate a 340 MB CBZ where Central Directory + ZIP64 EOCD sit at the end
    constexpr uint64_t kTotalSize = 340ull * 1024ull * 1024ull;
    std::vector<uint8_t> cd;
    PushU32(cd, 0x02014b50u);
    PushU16(cd, 45);
    PushU16(cd, 45);
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU32(cd, 0);
    PushU32(cd, static_cast<uint32_t>(cover_png.size()));
    PushU32(cd, static_cast<uint32_t>(cover_png.size()));
    PushU16(cd, static_cast<uint16_t>(cov_name.size()));
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU16(cd, 0);
    PushU32(cd, 0);
    PushU32(cd, 0);  // local header at offset 0
    cd.insert(cd.end(), cov_name.begin(), cov_name.end());
    uint64_t cd_sz = cd.size();

    size_t tail_struct_sz = cd_sz + 56 + 20 + 22;
    uint64_t tail_off = kTotalSize - tail_struct_sz;
    uint64_t cd_off = tail_off;
    uint64_t z64_eocd_off = cd_off + cd_sz;

    std::vector<uint8_t> tail = std::move(cd);
    // ZIP64 EOCD Record (56 bytes)
    PushU32(tail, 0x06064b50u);
    PushU64(tail, 44);
    PushU16(tail, 45);
    PushU16(tail, 45);
    PushU32(tail, 0);
    PushU32(tail, 0);
    PushU64(tail, 1);
    PushU64(tail, 1);
    PushU64(tail, cd_sz);
    PushU64(tail, cd_off);
    // ZIP64 EOCD Locator (20 bytes)
    PushU32(tail, 0x07064b50u);
    PushU32(tail, 0);
    PushU64(tail, z64_eocd_off);
    PushU32(tail, 1);
    // Standard EOCD (22 bytes)
    PushU32(tail, 0x06054b50u);
    PushU16(tail, 0);
    PushU16(tail, 0);
    PushU16(tail, 1);
    PushU16(tail, 1);
    PushU32(tail, static_cast<uint32_t>(cd_sz));
    PushU32(tail, 0xFFFFFFFFu);  // requires ZIP64 CD offset
    PushU16(tail, 0);

    auto* sparse = new SparseMockStream(kTotalSize, std::move(head), std::move(tail), tail_off);
    HBITMAP hbmp = nullptr;
    assert(kodabra_thumb::RenderThumbnailFromStream(sparse, kTotalSize, ".cbz", 256u, &hbmp) && hbmp);
    assert(sparse->bytes_read() < 1024ull * 1024ull);
    DeleteObject(hbmp);
    sparse->Release();
  }

  // 11. Verify CBR RAR5 STORE + misnamed ZIP .cbr via RenderThumbnailFromStream
  {
    auto mk_rar5_file = [](uint64_t fflags, uint64_t method, const std::string& name,
                           const uint8_t* data, size_t dlen) {
      std::vector<uint8_t> body;
      PushVint(body, 2);  // FILE block
      PushVint(body, 0x02);  // has data area
      PushVint(body, dlen);  // data_sz
      PushVint(body, fflags);
      PushVint(body, dlen);  // unpacked size
      PushVint(body, 0);  // attrs
      PushVint(body, method << 7);  // comp info (method=0 => store)
      PushVint(body, 0);  // host os
      PushVint(body, name.size());
      body.insert(body.end(), name.begin(), name.end());

      std::vector<uint8_t> blk;
      PushU32(blk, 0);  // crc placeholder
      PushVint(blk, body.size());
      blk.insert(blk.end(), body.begin(), body.end());
      blk.insert(blk.end(), data, data + dlen);
      return blk;
    };
    std::vector<uint8_t> rar5 = {'R', 'a', 'r', '!', 0x1a, 0x07, 0x01, 0x00};
    auto dir_blk = mk_rar5_file(0x01, 0, "scans", nullptr, 0);
    const uint8_t dummy_comp[] = {0xaa, 0xbb, 0xcc, 0xdd};
    auto comp_blk = mk_rar5_file(0x00, 3, "000_compressed.png", dummy_comp, sizeof(dummy_comp));
    auto p10_blk = mk_rar5_file(0x00, 0, "scans/page10.png", kodabra_thumb::kBadgePdf, kodabra_thumb::kBadgePdfLen);
    auto p2_blk = mk_rar5_file(0x00, 0, "scans/page2.png", kodabra_thumb::kBadgeCbr, kodabra_thumb::kBadgeCbrLen);
    rar5.insert(rar5.end(), dir_blk.begin(), dir_blk.end());
    rar5.insert(rar5.end(), comp_blk.begin(), comp_blk.end());
    rar5.insert(rar5.end(), p10_blk.begin(), p10_blk.end());
    rar5.insert(rar5.end(), p2_blk.begin(), p2_blk.end());

    std::vector<uint8_t> cov;
    assert(kodabra_thumb::ExtractCbrCover(rar5.data(), rar5.size(), cov));
    assert(cov.size() == kodabra_thumb::kBadgeCbrLen &&
           std::memcmp(cov.data(), kodabra_thumb::kBadgeCbr, kodabra_thumb::kBadgeCbrLen) == 0);

    IStream* rar_stream = SHCreateMemStream(rar5.data(), static_cast<UINT>(rar5.size()));
    assert(rar_stream != nullptr);
    HBITMAP hbmp_rar = nullptr;
    assert(kodabra_thumb::RenderThumbnailFromStream(rar_stream, rar5.size(), ".cbr", 128u, &hbmp_rar) && hbmp_rar);
    DeleteObject(hbmp_rar);
    rar_stream->Release();

    // Misnamed ZIP with .cbr extension should still render via stream
    std::vector<uint8_t> zip_cover(kodabra_thumb::kBadgeCbr, kodabra_thumb::kBadgeCbr + kodabra_thumb::kBadgeCbrLen);
    auto zip_cbr = BuildStoredZip({{"01.png", zip_cover}});
    IStream* zip_stream = SHCreateMemStream(zip_cbr.data(), static_cast<UINT>(zip_cbr.size()));
    assert(zip_stream != nullptr);
    HBITMAP hbmp_zip = nullptr;
    assert(kodabra_thumb::RenderThumbnailFromStream(zip_stream, zip_cbr.size(), ".cbr", 128u, &hbmp_zip) && hbmp_zip);
    DeleteObject(hbmp_zip);
    zip_stream->Release();
  }

  std::cout << "kodabra-thumb C++ tests passed (11/11)." << std::endl;
  return 0;
}
