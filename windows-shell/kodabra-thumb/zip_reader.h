#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <string>
#include <string_view>
#include <vector>

namespace kodabra_zip {

inline uint16_t read_u16(const uint8_t* p) {
  return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

inline uint32_t read_u32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) |
         (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) |
         (static_cast<uint32_t>(p[3]) << 24);
}

inline uint64_t read_u64(const uint8_t* p) {
  return static_cast<uint64_t>(read_u32(p)) |
         (static_cast<uint64_t>(read_u32(p + 4)) << 32);
}

struct ZipEntry {
  std::string name;
  uint16_t method = 0;
  uint64_t comp_size = 0;
  uint64_t uncomp_size = 0;
  uint64_t local_offset = 0;
  bool is_dir = false;
};

struct ByteReader {
  uint64_t size = 0;
  void* ctx = nullptr;
  bool (*read_at)(void* ctx, uint64_t offset, uint8_t* dst, size_t count) = nullptr;
};

struct MemReaderCtx {
  const uint8_t* data = nullptr;
  size_t size = 0;
};

inline bool MemReadAt(void* ctx, uint64_t offset, uint8_t* dst, size_t count) {
  const auto* m = static_cast<const MemReaderCtx*>(ctx);
  if (!m || !m->data) return false;
  if (offset > m->size || count > m->size - static_cast<size_t>(offset)) return false;
  if (count > 0) {
    std::memcpy(dst, m->data + static_cast<size_t>(offset), count);
  }
  return true;
}

inline ByteReader MakeMemoryReader(const MemReaderCtx& mem) {
  return ByteReader{mem.size, const_cast<MemReaderCtx*>(&mem), &MemReadAt};
}

struct BitReader {
  const uint8_t* data = nullptr;
  size_t size = 0;
  size_t byte_pos = 0;
  uint32_t bit_buf = 0;
  int bit_cnt = 0;

  bool ensure(int n) {
    while (bit_cnt < n) {
      if (byte_pos >= size) return false;
      bit_buf |= static_cast<uint32_t>(data[byte_pos++]) << bit_cnt;
      bit_cnt += 8;
    }
    return true;
  }

  bool read_bits(int n, uint32_t& out) {
    if (n == 0) {
      out = 0;
      return true;
    }
    if (!ensure(n)) return false;
    out = bit_buf & ((1u << n) - 1u);
    bit_buf >>= n;
    bit_cnt -= n;
    return true;
  }

  void align_byte() {
    int skip = bit_cnt & 7;
    bit_buf >>= skip;
    bit_cnt -= skip;
  }

  bool read_bytes_aligned(uint8_t* dst, size_t n) {
    align_byte();
    size_t i = 0;
    while (bit_cnt >= 8 && i < n) {
      dst[i++] = static_cast<uint8_t>(bit_buf & 0xffu);
      bit_buf >>= 8;
      bit_cnt -= 8;
    }
    if (byte_pos + (n - i) > size) return false;
    if (n > i) {
      std::memcpy(dst + i, data + byte_pos, n - i);
      byte_pos += (n - i);
    }
    return true;
  }
};

struct HuffTable {
  std::array<int, 16> counts{};
  std::vector<uint16_t> symbols;

  bool build(const uint8_t* lengths, size_t num_syms) {
    counts.fill(0);
    for (size_t i = 0; i < num_syms; ++i) {
      if (lengths[i] > 15) return false;
      counts[lengths[i]]++;
    }
    if (counts[0] == static_cast<int>(num_syms)) {
      symbols.clear();
      return true;
    }
    int left = 1;
    for (int len = 1; len <= 15; ++len) {
      left <<= 1;
      left -= counts[len];
      if (left < 0) return false;
    }
    std::array<int, 16> offsets{};
    int total = 0;
    for (int len = 1; len <= 15; ++len) {
      offsets[len] = total;
      total += counts[len];
    }
    symbols.assign(static_cast<size_t>(total), 0);
    for (size_t sym = 0; sym < num_syms; ++sym) {
      uint8_t len = lengths[sym];
      if (len != 0) {
        symbols[static_cast<size_t>(offsets[len]++)] = static_cast<uint16_t>(sym);
      }
    }
    return true;
  }

  bool decode(BitReader& br, uint16_t& sym) const {
    int code = 0;
    int first = 0;
    int index = 0;
    for (int len = 1; len <= 15; ++len) {
      uint32_t bit = 0;
      if (!br.read_bits(1, bit)) return false;
      code |= static_cast<int>(bit);
      int count = counts[len];
      if (code - count < first) {
        size_t pos = static_cast<size_t>(index + (code - first));
        if (pos >= symbols.size()) return false;
        sym = symbols[pos];
        return true;
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    return false;
  }
};

inline bool inflate_deflate(const uint8_t* src, size_t src_len, size_t max_out, std::vector<uint8_t>& out) {
  out.clear();
  BitReader br{src, src_len, 0, 0, 0};

  static constexpr uint16_t kLenBase[29] = {
      3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27,
      31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
  static constexpr uint8_t kLenExtra[29] = {
      0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2,
      2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
  static constexpr uint16_t kDistBase[30] = {
      1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
      257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577};
  static constexpr uint8_t kDistExtra[30] = {
      0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
      7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13};
  static constexpr uint8_t kClOrder[19] = {
      16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};

  uint32_t bfinal = 0;
  do {
    uint32_t btype = 0;
    if (!br.read_bits(1, bfinal) || !br.read_bits(2, btype)) return false;

    if (btype == 0) {
      uint8_t hdr[4]{};
      if (!br.read_bytes_aligned(hdr, 4)) return false;
      uint16_t len = read_u16(hdr);
      uint16_t nlen = read_u16(hdr + 2);
      if (static_cast<uint16_t>(~len) != nlen) return false;
      if (out.size() + len > max_out) return false;
      size_t old_sz = out.size();
      out.resize(old_sz + len);
      if (!br.read_bytes_aligned(out.data() + old_sz, len)) return false;
      continue;
    }

    HuffTable lit_table;
    HuffTable dist_table;

    if (btype == 1) {
      std::array<uint8_t, 288> lit_lens{};
      for (int i = 0; i <= 143; ++i) lit_lens[i] = 8;
      for (int i = 144; i <= 255; ++i) lit_lens[i] = 9;
      for (int i = 256; i <= 279; ++i) lit_lens[i] = 7;
      for (int i = 280; i <= 287; ++i) lit_lens[i] = 8;
      std::array<uint8_t, 32> dist_lens{};
      dist_lens.fill(5);
      if (!lit_table.build(lit_lens.data(), lit_lens.size())) return false;
      if (!dist_table.build(dist_lens.data(), dist_lens.size())) return false;
    } else if (btype == 2) {
      uint32_t hlit = 0, hdist = 0, hclen = 0;
      if (!br.read_bits(5, hlit) || !br.read_bits(5, hdist) || !br.read_bits(4, hclen)) return false;
      hlit += 257;
      hdist += 1;
      hclen += 4;
      if (hlit > 286 || hdist > 30) return false;

      std::array<uint8_t, 19> cl_lens{};
      for (uint32_t i = 0; i < hclen; ++i) {
        uint32_t v = 0;
        if (!br.read_bits(3, v)) return false;
        cl_lens[kClOrder[i]] = static_cast<uint8_t>(v);
      }
      HuffTable cl_table;
      if (!cl_table.build(cl_lens.data(), cl_lens.size())) return false;

      std::vector<uint8_t> all_lens;
      all_lens.reserve(hlit + hdist);
      while (all_lens.size() < hlit + hdist) {
        uint16_t sym = 0;
        if (!cl_table.decode(br, sym)) return false;
        if (sym < 16) {
          all_lens.push_back(static_cast<uint8_t>(sym));
        } else {
          uint8_t val = 0;
          uint32_t extra = 0;
          uint32_t rep = 0;
          if (sym == 16) {
            if (all_lens.empty() || !br.read_bits(2, extra)) return false;
            val = all_lens.back();
            rep = 3 + extra;
          } else if (sym == 17) {
            if (!br.read_bits(3, extra)) return false;
            rep = 3 + extra;
          } else if (sym == 18) {
            if (!br.read_bits(7, extra)) return false;
            rep = 11 + extra;
          } else {
            return false;
          }
          if (all_lens.size() + rep > hlit + hdist) return false;
          all_lens.insert(all_lens.end(), rep, val);
        }
      }
      if (!lit_table.build(all_lens.data(), hlit)) return false;
      if (!dist_table.build(all_lens.data() + hlit, hdist)) return false;
    } else {
      return false;
    }

    for (;;) {
      uint16_t sym = 0;
      if (!lit_table.decode(br, sym)) return false;
      if (sym < 256) {
        if (out.size() + 1 > max_out) return false;
        out.push_back(static_cast<uint8_t>(sym));
      } else if (sym == 256) {
        break;
      } else {
        uint16_t len_idx = sym - 257;
        if (len_idx >= 29) return false;
        uint32_t extra_l = 0;
        if (!br.read_bits(kLenExtra[len_idx], extra_l)) return false;
        uint32_t match_len = kLenBase[len_idx] + extra_l;

        uint16_t d_sym = 0;
        if (!dist_table.decode(br, d_sym) || d_sym >= 30) return false;
        uint32_t extra_d = 0;
        if (!br.read_bits(kDistExtra[d_sym], extra_d)) return false;
        uint32_t dist = kDistBase[d_sym] + extra_d;

        if (dist == 0 || dist > out.size() || out.size() + match_len > max_out) return false;
        for (uint32_t k = 0; k < match_len; ++k) {
          uint8_t b = out[out.size() - dist];
          out.push_back(b);
        }
      }
    }
  } while (bfinal == 0);

  return true;
}

inline bool parse_entries_reader(const ByteReader& reader, std::vector<ZipEntry>& entries) {
  entries.clear();
  if (!reader.read_at || reader.size < 22) return false;

  uint64_t tail_len_u64 = std::min<uint64_t>(reader.size, 65557ull);
  uint64_t tail_off = reader.size - tail_len_u64;
  size_t tail_len = static_cast<size_t>(tail_len_u64);
  std::vector<uint8_t> tail(tail_len);
  if (!reader.read_at(reader.ctx, tail_off, tail.data(), tail_len)) return false;

  size_t eocd_rel = SIZE_MAX;
  size_t fallback_rel = SIZE_MAX;
  for (size_t pos = tail_len - 22;; --pos) {
    if (read_u32(tail.data() + pos) == 0x06054b50u) {
      uint16_t comment_len = read_u16(tail.data() + pos + 20);
      if (tail_off + pos + 22 + comment_len == reader.size) {
        eocd_rel = pos;
        break;
      }
      if (fallback_rel == SIZE_MAX && pos + 22 + comment_len <= tail_len) {
        fallback_rel = pos;
      }
    }
    if (pos == 0) break;
  }
  if (eocd_rel == SIZE_MAX) eocd_rel = fallback_rel;
  if (eocd_rel == SIZE_MAX) return false;

  uint64_t eocd_abs = tail_off + eocd_rel;
  uint64_t total_entries = read_u16(tail.data() + eocd_rel + 10);
  uint64_t cd_size = read_u32(tail.data() + eocd_rel + 12);
  uint64_t cd_offset = read_u32(tail.data() + eocd_rel + 16);

  bool maybe_zip64 = (total_entries == 0xFFFFu || cd_size == 0xFFFFFFFFu || cd_offset == 0xFFFFFFFFu);
  if (eocd_abs >= 20) {
    uint8_t loc[20]{};
    bool got_loc = false;
    if (eocd_rel >= 20) {
      std::memcpy(loc, tail.data() + eocd_rel - 20, 20);
      got_loc = true;
    } else {
      got_loc = reader.read_at(reader.ctx, eocd_abs - 20, loc, 20);
    }
    if (got_loc && read_u32(loc) == 0x07064b50u) {
      uint64_t zip64_eocd_off = read_u64(loc + 8);
      if (zip64_eocd_off + 56 <= eocd_abs) {
        uint8_t zrec[56]{};
        if (reader.read_at(reader.ctx, zip64_eocd_off, zrec, 56) && read_u32(zrec) == 0x06064b50u) {
          total_entries = read_u64(zrec + 32);
          cd_size = read_u64(zrec + 40);
          cd_offset = read_u64(zrec + 48);
          maybe_zip64 = false;
        }
      }
    }
  }
  if (maybe_zip64 && (cd_size == 0xFFFFFFFFu || cd_offset == 0xFFFFFFFFu)) {
    return false;
  }

  constexpr uint64_t kMaxCdBytes = 32ull * 1024ull * 1024ull;
  if (cd_size == 0 || cd_size > kMaxCdBytes || cd_offset > reader.size || cd_size > reader.size - cd_offset) {
    return false;
  }

  std::vector<uint8_t> cd(static_cast<size_t>(cd_size));
  if (!reader.read_at(reader.ctx, cd_offset, cd.data(), cd.size())) return false;

  size_t p = 0;
  size_t cd_end = cd.size();
  entries.reserve(static_cast<size_t>(std::min<uint64_t>(total_entries, 200000ull)));
  for (uint64_t idx = 0; idx < total_entries && p + 46 <= cd_end; ++idx) {
    if (read_u32(cd.data() + p) != 0x02014b50u) return false;
    uint16_t method = read_u16(cd.data() + p + 10);
    uint64_t comp_size = read_u32(cd.data() + p + 20);
    uint64_t uncomp_size = read_u32(cd.data() + p + 24);
    uint16_t fname_len = read_u16(cd.data() + p + 28);
    uint16_t extra_len = read_u16(cd.data() + p + 30);
    uint16_t comment_len = read_u16(cd.data() + p + 32);
    uint64_t local_offset = read_u32(cd.data() + p + 42);
    size_t next_p = p + 46 + fname_len + extra_len + comment_len;
    if (next_p > cd_end) return false;

    if (uncomp_size == 0xFFFFFFFFu || comp_size == 0xFFFFFFFFu || local_offset == 0xFFFFFFFFu) {
      size_t ep = p + 46 + fname_len;
      size_t ep_end = ep + extra_len;
      while (ep + 4 <= ep_end) {
        uint16_t hid = read_u16(cd.data() + ep);
        uint16_t hsz = read_u16(cd.data() + ep + 2);
        ep += 4;
        if (ep + hsz > ep_end) break;
        if (hid == 0x0001u) {
          size_t zp = ep;
          size_t zend = ep + hsz;
          if (uncomp_size == 0xFFFFFFFFu && zp + 8 <= zend) {
            uncomp_size = read_u64(cd.data() + zp);
            zp += 8;
          }
          if (comp_size == 0xFFFFFFFFu && zp + 8 <= zend) {
            comp_size = read_u64(cd.data() + zp);
            zp += 8;
          }
          if (local_offset == 0xFFFFFFFFu && zp + 8 <= zend) {
            local_offset = read_u64(cd.data() + zp);
            zp += 8;
          }
          break;
        }
        ep += hsz;
      }
    }

    std::string name(reinterpret_cast<const char*>(cd.data() + p + 46), fname_len);
    bool is_dir = !name.empty() && (name.back() == '/' || name.back() == '\\');
    entries.push_back(ZipEntry{std::move(name), method, comp_size, uncomp_size, local_offset, is_dir});
    p = next_p;
  }
  return !entries.empty();
}

inline bool read_entry_reader(const ByteReader& reader, const ZipEntry& e, size_t max_bytes, std::vector<uint8_t>& out) {
  out.clear();
  if (!reader.read_at || e.is_dir || e.uncomp_size > max_bytes) return false;
  if (e.method == 0 && e.comp_size > max_bytes) return false;
  if (e.method == 8 && e.comp_size > static_cast<uint64_t>(max_bytes) * 2ull) return false;
  if (e.method != 0 && e.method != 8) return false;
  if (e.local_offset > reader.size || 30 > reader.size - e.local_offset) return false;

  uint8_t lhdr[30]{};
  if (!reader.read_at(reader.ctx, e.local_offset, lhdr, 30)) return false;
  if (read_u32(lhdr) != 0x04034b50u) return false;

  uint16_t fname_len = read_u16(lhdr + 26);
  uint16_t extra_len = read_u16(lhdr + 28);
  uint64_t payload_off = e.local_offset + 30ull + fname_len + extra_len;
  if (payload_off > reader.size || e.comp_size > reader.size - payload_off) return false;

  std::vector<uint8_t> comp(static_cast<size_t>(e.comp_size));
  if (e.comp_size > 0 && !reader.read_at(reader.ctx, payload_off, comp.data(), comp.size())) return false;

  if (e.method == 0) {
    out = std::move(comp);
    return true;
  }
  return inflate_deflate(comp.data(), comp.size(), max_bytes, out);
}

inline bool parse_entries(const uint8_t* data, size_t size, std::vector<ZipEntry>& entries) {
  entries.clear();
  if (!data || size < 22) return false;
  MemReaderCtx mem{data, size};
  return parse_entries_reader(MakeMemoryReader(mem), entries);
}

inline bool read_entry(const uint8_t* data, size_t size, const ZipEntry& e, size_t max_bytes, std::vector<uint8_t>& out) {
  out.clear();
  if (!data) return false;
  MemReaderCtx mem{data, size};
  return read_entry_reader(MakeMemoryReader(mem), e, max_bytes, out);
}

}  // namespace kodabra_zip
