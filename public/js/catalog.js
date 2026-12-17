/* VTuber Clip Studio Pure-Web · 内置管人图鉴、16 套 ASS 配色、默认规则/术语表/字体列表
 * 纯原生 JS，无构建依赖。数据源：engine/catalog_data.py + engine/renderer.py::BASE_PALETTE + config_store.py
 */
(function (global) {
  "use strict";

  const MAX_DURATION_SEC = 660; // 硬锁：≤ 11 分钟

  const BUILTIN_CATALOG = [
  {
    "id": "kurumu",
    "agency": "VSPO!",
    "cn": "夜乃くろむ",
    "sub": "VSPO! · 夜乃krm",
    "query": "夜乃くろむ 切り抜き",
    "bili_kw": "夜乃くろむ",
    "aliases": [
      "夜乃くろむ",
      "くろむ"
    ],
    "yt_search": "夜乃くろむ / Yano Kuromu"
  },
  {
    "id": "sumire",
    "agency": "VSPO!",
    "cn": "花芽すみれ",
    "sub": "VSPO! · 花芽堇",
    "query": "花芽すみれ 切り抜き",
    "bili_kw": "花芽堇",
    "aliases": [
      "花芽すみれ",
      "すみれ"
    ],
    "yt_search": "花芽すみれ / Kaga Sumire"
  },
  {
    "id": "nazuna",
    "agency": "VSPO!",
    "cn": "花芽なずな",
    "sub": "VSPO! · 花芽荠",
    "query": "花芽なずな 切り抜き",
    "bili_kw": "花芽なずな",
    "aliases": [
      "花芽なずな",
      "なずな"
    ],
    "yt_search": "花芽なずな / Kaga Nazuna"
  },
  {
    "id": "uruha",
    "agency": "VSPO!",
    "cn": "一ノ瀬うるは",
    "sub": "VSPO! · 一之濑丽",
    "query": "一ノ瀬うるは 切り抜き",
    "bili_kw": "一之濑うるは",
    "aliases": [
      "一ノ瀬うるは",
      "うるは"
    ],
    "yt_search": "一ノ瀬うるは / Ichinose Uruha"
  },
  {
    "id": "toto",
    "agency": "VSPO!",
    "cn": "小雀とと",
    "sub": "VSPO! · 小雀toto",
    "query": "小雀とと 切り抜き",
    "bili_kw": "小雀とと",
    "aliases": [
      "小雀とと",
      "とと"
    ],
    "yt_search": "小雀とと / Kogara Toto"
  },
  {
    "id": "noa",
    "agency": "VSPO!",
    "cn": "胡桃のあ",
    "sub": "VSPO! · 胡桃诺娅",
    "query": "胡桃のあ 切り抜き",
    "bili_kw": "胡桃のあ",
    "aliases": [
      "胡桃のあ",
      "のあ"
    ],
    "yt_search": "胡桃のあ / Kurumi Noah"
  },
  {
    "id": "mimi",
    "agency": "VSPO!",
    "cn": "兎咲ミミ",
    "sub": "VSPO! · 兔咲弥弥",
    "query": "兎咲ミミ 切り抜き",
    "bili_kw": "兎咲ミミ",
    "aliases": [
      "兎咲ミミ",
      "ミミ"
    ],
    "yt_search": "兎咲ミミ / Tosaki Mimi"
  },
  {
    "id": "sena",
    "agency": "VSPO!",
    "cn": "空澄セナ",
    "sub": "VSPO! · 空澄塞娜",
    "query": "空澄セナ 切り抜き",
    "bili_kw": "空澄セナ",
    "aliases": [
      "空澄セナ",
      "セナ"
    ],
    "yt_search": "空澄セナ / Asumi Sena"
  },
  {
    "id": "hinano",
    "agency": "VSPO!",
    "cn": "橘ひなの",
    "sub": "VSPO! · 橘雏乃",
    "query": "橘ひなの 切り抜き",
    "bili_kw": "橘ひなの",
    "aliases": [
      "橘ひなの",
      "ひなの"
    ],
    "yt_search": "橘ひなの / Tachibana Hinano"
  },
  {
    "id": "lisa",
    "agency": "VSPO!",
    "cn": "英リサ",
    "sub": "VSPO! · 英丽萨",
    "query": "英リサ 切り抜き",
    "bili_kw": "英リサ",
    "aliases": [
      "英リサ",
      "リサ"
    ],
    "yt_search": "英リサ / Hanabusa Lisa"
  },
  {
    "id": "ren",
    "agency": "VSPO!",
    "cn": "如月れん",
    "sub": "VSPO! · 如月莲",
    "query": "如月れん 切り抜き",
    "bili_kw": "如月れん",
    "aliases": [
      "如月れん",
      "れん"
    ],
    "yt_search": "如月れん / Kisaragi Ren"
  },
  {
    "id": "qpi",
    "agency": "VSPO!",
    "cn": "神成きゅぴ",
    "sub": "VSPO! · 神成Qpi",
    "query": "神成きゅぴ 切り抜き",
    "bili_kw": "神成きゅぴ",
    "aliases": [
      "神成きゅぴ",
      "きゅぴ"
    ],
    "yt_search": "神成きゅぴ / Kaminari Qpi"
  },
  {
    "id": "beni",
    "agency": "VSPO!",
    "cn": "八雲べに",
    "sub": "VSPO! · 八云红",
    "query": "八雲べに 切り抜き",
    "bili_kw": "八雲べに",
    "aliases": [
      "八雲べに",
      "べに"
    ],
    "yt_search": "八雲べに / Yakumo Beni"
  },
  {
    "id": "ema",
    "agency": "VSPO!",
    "cn": "藍沢エマ",
    "sub": "VSPO! · 蓝泽艾玛",
    "query": "藍沢エマ 切り抜き",
    "bili_kw": "藍沢エマ",
    "aliases": [
      "藍沢エマ",
      "エマ"
    ],
    "yt_search": "藍沢エマ / Aizawa Ema"
  },
  {
    "id": "runa",
    "agency": "VSPO!",
    "cn": "紫宮るな",
    "sub": "VSPO! · 紫宫露娜",
    "query": "紫宮るな 切り抜き",
    "bili_kw": "紫宮るな",
    "aliases": [
      "紫宮るな",
      "るな"
    ],
    "yt_search": "紫宮るな / Shinomiya Runa"
  },
  {
    "id": "tsuna",
    "agency": "VSPO!",
    "cn": "猫汰つな",
    "sub": "VSPO! · 猫汰津奈",
    "query": "猫汰つな 切り抜き",
    "bili_kw": "猫汰つな",
    "aliases": [
      "猫汰つな",
      "つな"
    ],
    "yt_search": "猫汰つな / Nekota Tsuna"
  },
  {
    "id": "ramune",
    "agency": "VSPO!",
    "cn": "白波らむね",
    "sub": "VSPO! · 白波拉姆涅",
    "query": "白波らむね 切り抜き",
    "bili_kw": "白波らむね",
    "aliases": [
      "白波らむね",
      "らむね"
    ],
    "yt_search": "白波らむね / Shiranami Ramune"
  },
  {
    "id": "met",
    "agency": "VSPO!",
    "cn": "小森めと",
    "sub": "VSPO! · 小森美兔",
    "query": "小森めと 切り抜き",
    "bili_kw": "小森めと",
    "aliases": [
      "小森めと",
      "めと"
    ],
    "yt_search": "小森めと / Komori Met"
  },
  {
    "id": "akari",
    "agency": "VSPO!",
    "cn": "夢野あかり",
    "sub": "VSPO! · 梦野明里",
    "query": "夢野あかり 切り抜き",
    "bili_kw": "夢野あかり",
    "aliases": [
      "夢野あかり",
      "あかり"
    ],
    "yt_search": "夢野あかり / Yumeno Akari"
  },
  {
    "id": "kokage",
    "agency": "VSPO!",
    "cn": "紡木こかげ",
    "sub": "VSPO! · 纺木小影",
    "query": "紡木こかげ 切り抜き",
    "bili_kw": "纺木こかげ",
    "aliases": [
      "紡木こかげ",
      "こかげ"
    ],
    "yt_search": "紡木こかげ / Tsumugi Kokage"
  },
  {
    "id": "yuuhi",
    "agency": "VSPO!",
    "cn": "千燈ゆうひ",
    "sub": "VSPO! · 千灯夕阳",
    "query": "千燈ゆうひ 切り抜き",
    "bili_kw": "千燈ゆうひ",
    "aliases": [
      "千燈ゆうひ",
      "ゆうひ"
    ],
    "yt_search": "千燈ゆうひ / Sendo Yuuhi"
  },
  {
    "id": "hanabi",
    "agency": "VSPO!",
    "cn": "蝶屋はなび",
    "sub": "VSPO! · 蝶屋花火",
    "query": "蝶屋はなび 切り抜き",
    "bili_kw": "蝶屋はなび",
    "aliases": [
      "蝶屋はなび",
      "はなび"
    ],
    "yt_search": "蝶屋はなび / Choya Hanabi"
  },
  {
    "id": "moka",
    "agency": "VSPO!",
    "cn": "甘結もか",
    "sub": "VSPO! · 甘结摩卡",
    "query": "甘結もか 切り抜き",
    "bili_kw": "甘結もか",
    "aliases": [
      "甘結もか",
      "もか"
    ],
    "yt_search": "甘結もか / Amayui Moka"
  },
  {
    "id": "ririmu",
    "agency": "NIJISANJI",
    "cn": "魔界莉莉姆",
    "sub": "NIJISANJI · 魔界ノりりむ",
    "query": "魔界ノりりむ 切り抜き",
    "bili_kw": "魔界莉莉姆",
    "aliases": [
      "魔界ノりりむ",
      "りりむ"
    ],
    "yt_search": "魔界ノりりむ にじさんじ"
  },
  {
    "id": "tamako",
    "agency": "NIJISANJI",
    "cn": "云母玉子",
    "sub": "NIJISANJI · Speciale",
    "query": "雲母たまこ 切り抜き",
    "bili_kw": "云母玉子",
    "aliases": [
      "雲母たまこ",
      "たまこ"
    ],
    "yt_search": "雲母たまこ / Kirara Tamako"
  },
  {
    "id": "soma",
    "agency": "NIJISANJI",
    "cn": "酒寄飒马",
    "sub": "NIJISANJI · Speciale",
    "query": "酒寄颯馬 切り抜き",
    "bili_kw": "酒寄飒马",
    "aliases": [
      "酒寄颯馬",
      "酒寄",
      "颯馬"
    ],
    "yt_search": "酒寄颯馬 / Sakayori Soma"
  },
  {
    "id": "berry",
    "agency": "NIJISANJI",
    "cn": "早乙女蓓丽",
    "sub": "NIJISANJI · Speciale",
    "query": "早乙女ベリー 切り抜き",
    "bili_kw": "早乙女蓓丽",
    "aliases": [
      "早乙女ベリー",
      "ベリー"
    ],
    "yt_search": "早乙女ベリー / Saotome Berry"
  },
  {
    "id": "suzuna",
    "agency": "NIJISANJI",
    "cn": "七濑铃菜",
    "sub": "NIJISANJI · Speciale",
    "query": "七瀬すず菜 切り抜き",
    "bili_kw": "七濑铃菜",
    "aliases": [
      "七瀬すず菜",
      "すず菜"
    ],
    "yt_search": "七瀬すず菜 / Nanase Suzuna"
  },
  {
    "id": "trout",
    "agency": "NIJISANJI",
    "cn": "渚トラウト",
    "sub": "NIJISANJI · Speciale",
    "query": "渚トラウト 切り抜き",
    "bili_kw": "渚トラウト",
    "aliases": [
      "渚トラウト",
      "トラウト"
    ],
    "yt_search": "渚トラウト / Nagisa Trout"
  },
  {
    "id": "kuzuha",
    "agency": "NIJISANJI",
    "cn": "葛叶",
    "sub": "NIJISANJI · 葛葉",
    "query": "葛葉 切り抜き",
    "bili_kw": "葛叶",
    "aliases": [
      "葛葉",
      "くずは"
    ],
    "yt_search": "Kuzuha Channel 葛葉"
  },
  {
    "id": "kanae",
    "agency": "NIJISANJI",
    "cn": "叶",
    "sub": "NIJISANJI · 叶",
    "query": "叶 にじさんじ 切り抜き",
    "bili_kw": "叶 彩虹社",
    "aliases": [
      "叶",
      "かなえ"
    ],
    "yt_search": "Kanae Channel 叶"
  },
  {
    "id": "mito",
    "agency": "NIJISANJI",
    "cn": "月之美兔",
    "sub": "NIJISANJI · 月ノ美兎",
    "query": "月ノ美兎 切り抜き",
    "bili_kw": "月之美兔",
    "aliases": [
      "月ノ美兎",
      "委員長"
    ],
    "yt_search": "月ノ美兎"
  },
  {
    "id": "salome",
    "agency": "NIJISANJI",
    "cn": "壹百满天原莎乐美",
    "sub": "NIJISANJI · サロメ",
    "query": "壱百満天原サロメ 切り抜き",
    "bili_kw": "莎乐美",
    "aliases": [
      "壱百満天原サロメ",
      "サロメ"
    ],
    "yt_search": "壱百満天原サロメ / Hyakumantenbara Salome"
  },
  {
    "id": "lauren",
    "agency": "NIJISANJI",
    "cn": "劳伦·伊罗斯",
    "sub": "NIJISANJI · ローレン",
    "query": "ローレン・イロアス 切り抜き",
    "bili_kw": "劳伦",
    "aliases": [
      "ローレン・イロアス",
      "ローレン"
    ],
    "yt_search": "ローレン・イロアス / Lauren Iroas"
  },
  {
    "id": "fuwa",
    "agency": "NIJISANJI",
    "cn": "不破凑",
    "sub": "NIJISANJI · 不破湊",
    "query": "不破湊 切り抜き",
    "bili_kw": "不破凑",
    "aliases": [
      "不破湊",
      "ふわっち"
    ],
    "yt_search": "不破湊 / Fuwa Minato"
  },
  {
    "id": "kenmochi",
    "agency": "NIJISANJI",
    "cn": "剑持刀也",
    "sub": "NIJISANJI · 剣持刀也",
    "query": "剣持刀也 切り抜き",
    "bili_kw": "剑持刀也",
    "aliases": [
      "剣持刀也",
      "剣持"
    ],
    "yt_search": "剣持刀也"
  },
  {
    "id": "kagami",
    "agency": "NIJISANJI",
    "cn": "加贺美隼人",
    "sub": "NIJISANJI · 加賀美ハヤト",
    "query": "加賀美ハヤト 切り抜き",
    "bili_kw": "加贺美隼人",
    "aliases": [
      "加賀美ハヤト",
      "社長"
    ],
    "yt_search": "加賀美 ハヤト / Hayato Kagami"
  },
  {
    "id": "kaida",
    "agency": "NIJISANJI",
    "cn": "甲斐田晴",
    "sub": "NIJISANJI · 甲斐田晴",
    "query": "甲斐田晴 切り抜き",
    "bili_kw": "甲斐田晴",
    "aliases": [
      "甲斐田晴",
      "甲斐田"
    ],
    "yt_search": "甲斐田晴 / Kaida Haru"
  },
  {
    "id": "ibrahim",
    "agency": "NIJISANJI",
    "cn": "伊卜拉欣",
    "sub": "NIJISANJI · イブラヒム",
    "query": "イブラヒム 切り抜き",
    "bili_kw": "伊卜拉欣",
    "aliases": [
      "イブラヒム",
      "イブ"
    ],
    "yt_search": "イブラヒム【にじさんじ】"
  },
  {
    "id": "shiina",
    "agency": "NIJISANJI",
    "cn": "椎名唯华",
    "sub": "NIJISANJI · 椎名唯華",
    "query": "椎名唯華 切り抜き",
    "bili_kw": "椎名唯华",
    "aliases": [
      "椎名唯華",
      "しぃしぃ"
    ],
    "yt_search": "椎名唯華 / Shiina Yuika"
  },
  {
    "id": "sasaki",
    "agency": "NIJISANJI",
    "cn": "笹木咲",
    "sub": "NIJISANJI · 笹木咲",
    "query": "笹木咲 切り抜き",
    "bili_kw": "笹木咲",
    "aliases": [
      "笹木咲",
      "やよ"
    ],
    "yt_search": "笹木咲 / Sasaki Saku"
  },
  {
    "id": "himawari",
    "agency": "NIJISANJI",
    "cn": "本间向日葵",
    "sub": "NIJISANJI · 本間ひまわり",
    "query": "本間ひまわり 切り抜き",
    "bili_kw": "本间向日葵",
    "aliases": [
      "本間ひまわり",
      "ほんひま"
    ],
    "yt_search": "本間ひまわり - Himawari Honma"
  },
  {
    "id": "lize",
    "agency": "NIJISANJI",
    "cn": "莉泽·赫露艾斯塔",
    "sub": "NIJISANJI · リゼ",
    "query": "リゼ・ヘルエスタ 切り抜き",
    "bili_kw": "莉泽",
    "aliases": [
      "リゼ・ヘルエスタ",
      "リゼ"
    ],
    "yt_search": "リゼ・ヘルエスタ -Lize Helesta-"
  },
  {
    "id": "ange",
    "agency": "NIJISANJI",
    "cn": "安洁·卡特莉娜",
    "sub": "NIJISANJI · アンジュ",
    "query": "アンジュ・カトリーナ 切り抜き",
    "bili_kw": "安洁",
    "aliases": [
      "アンジュ・カトリーナ",
      "アンジュ"
    ],
    "yt_search": "アンジュ・カトリーナ - Ange Katrina -"
  },
  {
    "id": "toko",
    "agency": "NIJISANJI",
    "cn": "戌亥とこ",
    "sub": "NIJISANJI · とこ前辈",
    "query": "戌亥とこ 切り抜き",
    "bili_kw": "戌亥床",
    "aliases": [
      "戌亥とこ",
      "とこ"
    ],
    "yt_search": "戌亥とこ -Inui Toko-"
  },
  {
    "id": "sara",
    "agency": "NIJISANJI",
    "cn": "星川莎拉",
    "sub": "NIJISANJI · 星川サラ",
    "query": "星川サラ 切り抜き",
    "bili_kw": "星川莎拉",
    "aliases": [
      "星川サラ",
      "星川"
    ],
    "yt_search": "星川サラ / Sara Hoshikawa"
  },
  {
    "id": "furen",
    "agency": "NIJISANJI",
    "cn": "芙莲·E·露丝塔莉欧",
    "sub": "NIJISANJI · フレン",
    "query": "フレン・E・ルスタリオ 切り抜き",
    "bili_kw": "芙莲",
    "aliases": [
      "フレン・E・ルスタリオ",
      "フレン"
    ],
    "yt_search": "フレン・E・ルスタリオ"
  },
  {
    "id": "ars",
    "agency": "NIJISANJI",
    "cn": "阿尔斯·阿尔玛",
    "sub": "NIJISANJI · アルス",
    "query": "アルス・アルマル 切り抜き",
    "bili_kw": "阿尔斯",
    "aliases": [
      "アルス・アルマル",
      "アルス"
    ],
    "yt_search": "アルス・アルマル -ars almal-"
  },
  {
    "id": "yashiro",
    "agency": "NIJISANJI",
    "cn": "社筑",
    "sub": "NIJISANJI · 社築",
    "query": "社築 切り抜き",
    "bili_kw": "社筑",
    "aliases": [
      "社築",
      "やしきず"
    ],
    "yt_search": "社築"
  },
  {
    "id": "chama",
    "agency": "NIJISANJI",
    "cn": "花畑嘉依卡",
    "sub": "NIJISANJI · 花畑チャイカ",
    "query": "花畑チャイカ 切り抜き",
    "bili_kw": "花畑嘉依卡",
    "aliases": [
      "花畑チャイカ",
      "チャイカ"
    ],
    "yt_search": "花畑チャイカ"
  },
  {
    "id": "maimoto",
    "agency": "NIJISANJI",
    "cn": "舞元启介",
    "sub": "NIJISANJI · 舞元啓介",
    "query": "舞元啓介 切り抜き",
    "bili_kw": "舞元启介",
    "aliases": [
      "舞元啓介",
      "舞元"
    ],
    "yt_search": "舞元啓介"
  },
  {
    "id": "hibari",
    "agency": "NIJISANJI",
    "cn": "渡会云雀",
    "sub": "NIJISANJI · 渡会雲雀",
    "query": "渡会雲雀 切り抜き",
    "bili_kw": "渡会云雀",
    "aliases": [
      "渡会雲雀",
      "雲雀"
    ],
    "yt_search": "渡会雲雀 / Watarai Hibari"
  },
  {
    "id": "seraph",
    "agency": "NIJISANJI",
    "cn": "塞拉夫·达兹尔加登",
    "sub": "NIJISANJI · セラフ",
    "query": "セラフ・ダズルガーデン 切り抜き",
    "bili_kw": "塞拉夫",
    "aliases": [
      "セラフ・ダズルガーデン",
      "セラフ"
    ],
    "yt_search": "セラフ・ダズルガーデン / Seraph Dazzlegarden"
  },
  {
    "id": "shioriha",
    "agency": "NIJISANJI",
    "cn": "栞叶るり",
    "sub": "NIJISANJI · 栞叶琉璃",
    "query": "栞叶るり 切り抜き",
    "bili_kw": "栞叶るり",
    "aliases": [
      "栞叶るり",
      "るり"
    ],
    "yt_search": "栞叶るり / Shioriha Ruri"
  },
  {
    "id": "runrun",
    "agency": "NIJISANJI",
    "cn": "ルンルン",
    "sub": "NIJISANJI · 伦伦",
    "query": "ルンルン にじさんじ 切り抜き",
    "bili_kw": "ルンルン",
    "aliases": [
      "ルンルン",
      "るんちょま"
    ],
    "yt_search": "ルンルン / Lunlun【にじさんじ】"
  },
  {
    "id": "ishigami",
    "agency": "NIJISANJI",
    "cn": "石神のぞみ",
    "sub": "NIJISANJI · 石神望",
    "query": "石神のぞみ 切り抜き",
    "bili_kw": "石神のぞみ",
    "aliases": [
      "石神のぞみ",
      "石神"
    ],
    "yt_search": "石神のぞみ / Ishigami Nozomi"
  },
  {
    "id": "sophia",
    "agency": "NIJISANJI",
    "cn": "ソフィア・ヴァレンタイン",
    "sub": "NIJISANJI · 索菲亚",
    "query": "ソフィア・ヴァレンタイン 切り抜き",
    "bili_kw": "索菲亚 彩虹社",
    "aliases": [
      "ソフィア・ヴァレンタイン",
      "ソフィア"
    ],
    "yt_search": "ソフィア・ヴァレンタイン / Sophia Valentine"
  },
  {
    "id": "rito",
    "agency": "NIJISANJI",
    "cn": "宇佐美リト",
    "sub": "NIJISANJI · 宇佐美理人",
    "query": "宇佐美リト 切り抜き",
    "bili_kw": "宇佐美リト",
    "aliases": [
      "宇佐美リト",
      "リト"
    ],
    "yt_search": "宇佐美リト / Usami Rito"
  },
  {
    "id": "roumi",
    "agency": "NIJISANJI",
    "cn": "小柳ロウ",
    "sub": "NIJISANJI · 小柳狼",
    "query": "小柳ロウ 切り抜き",
    "bili_kw": "小柳ロウ",
    "aliases": [
      "小柳ロウ",
      "ロウ"
    ],
    "yt_search": "小柳ロウ / Koyanagi Rou"
  },
  {
    "id": "kaede",
    "agency": "NIJISANJI",
    "cn": "樋口枫",
    "sub": "NIJISANJI · 樋口楓",
    "query": "樋口楓 切り抜き",
    "bili_kw": "樋口枫",
    "aliases": [
      "樋口楓",
      "でろーん"
    ],
    "yt_search": "樋口楓【にじさんじ所属】"
  },
  {
    "id": "gaku",
    "agency": "NIJISANJI",
    "cn": "伏见学",
    "sub": "NIJISANJI · 伏見ガク",
    "query": "伏見ガク 切り抜き",
    "bili_kw": "伏见学",
    "aliases": [
      "伏見ガク",
      "ガク"
    ],
    "yt_search": "伏見ガク【にじさんじ所属】"
  },
  {
    "id": "ryushen",
    "agency": "NIJISANJI",
    "cn": "绿仙",
    "sub": "NIJISANJI · 緑仙",
    "query": "緑仙 切り抜き",
    "bili_kw": "绿仙",
    "aliases": [
      "緑仙",
      "りゅーしぇん"
    ],
    "yt_search": "緑仙 / Ryushen"
  },
  {
    "id": "kou",
    "agency": "NIJISANJI",
    "cn": "卯月光",
    "sub": "NIJISANJI · 卯月コウ",
    "query": "卯月コウ 切り抜き",
    "bili_kw": "卯月光",
    "aliases": [
      "卯月コウ",
      "コウ"
    ],
    "yt_search": "卯月コウ"
  },
  {
    "id": "rion",
    "agency": "NIJISANJI",
    "cn": "鹰宫莉音",
    "sub": "NIJISANJI · 鷹宮リオン",
    "query": "鷹宮リオン 切り抜き",
    "bili_kw": "鹰宫莉音",
    "aliases": [
      "鷹宮リオン",
      "リオン"
    ],
    "yt_search": "鷹宮リオン / Rion Takamiya"
  },
  {
    "id": "mikoto",
    "agency": "NIJISANJI",
    "cn": "龙胆尊",
    "sub": "NIJISANJI · 竜胆尊",
    "query": "竜胆尊 切り抜き",
    "bili_kw": "龙胆尊",
    "aliases": [
      "竜胆尊",
      "みこと"
    ],
    "yt_search": "竜胆 尊 / Rindou Mikoto"
  },
  {
    "id": "debidebi",
    "agency": "NIJISANJI",
    "cn": "德比德比·德比鲁",
    "sub": "NIJISANJI · でびる",
    "query": "でびでび・でびる 切り抜き",
    "bili_kw": "德比鲁",
    "aliases": [
      "でびでび・でびる",
      "でび"
    ],
    "yt_search": "でびでび・でびる"
  },
  {
    "id": "rikiichi",
    "agency": "NIJISANJI",
    "cn": "周·力一",
    "sub": "NIJISANJI · ジョー・力一",
    "query": "ジョー・力一 切り抜き",
    "bili_kw": "周力一",
    "aliases": [
      "ジョー・力一",
      "力一"
    ],
    "yt_search": "ジョー・力一 Joe Rikiichi"
  },
  {
    "id": "chima",
    "agency": "NIJISANJI",
    "cn": "町田千麻",
    "sub": "NIJISANJI · 町田ちま",
    "query": "町田ちま 切り抜き",
    "bili_kw": "町田千麻",
    "aliases": [
      "町田ちま",
      "ちま"
    ],
    "yt_search": "町田ちま【にじさんじ】"
  },
  {
    "id": "belmond",
    "agency": "NIJISANJI",
    "cn": "贝尔蒙德",
    "sub": "NIJISANJI · ベルモンド",
    "query": "ベルモンド・バンデラス 切り抜き",
    "bili_kw": "贝尔蒙德",
    "aliases": [
      "ベルモンド・バンデラス",
      "ベルさん"
    ],
    "yt_search": "ベルモンド・バンデラス"
  },
  {
    "id": "hakase",
    "agency": "NIJISANJI",
    "cn": "叶加濑冬雪",
    "sub": "NIJISANJI · 葉加瀬冬雪",
    "query": "葉加瀬冬雪 切り抜き",
    "bili_kw": "叶加濑冬雪",
    "aliases": [
      "葉加瀬冬雪",
      "はかちぇ"
    ],
    "yt_search": "葉加瀬 冬雪 / Hakase Fuyuki"
  },
  {
    "id": "yorumi",
    "agency": "NIJISANJI",
    "cn": "夜见蕾娜",
    "sub": "NIJISANJI · 夜見れな",
    "query": "夜見れな 切り抜き",
    "bili_kw": "夜见蕾娜",
    "aliases": [
      "夜見れな",
      "よるみ"
    ],
    "yt_search": "夜見れな / Yorumi Rena"
  },
  {
    "id": "amamiya",
    "agency": "NIJISANJI",
    "cn": "天宫心",
    "sub": "NIJISANJI · 天宮こころ",
    "query": "天宮こころ 切り抜き",
    "bili_kw": "天宫心",
    "aliases": [
      "天宮こころ",
      "あまみゃ"
    ],
    "yt_search": "天宮 こころ / Amamya Ch."
  },
  {
    "id": "petit",
    "agency": "NIJISANJI",
    "cn": "拉托娜·普蒂",
    "sub": "NIJISANJI · ラトナ・プティ",
    "query": "ラトナ・プティ 切り抜き",
    "bili_kw": "普蒂",
    "aliases": [
      "ラトナ・プティ",
      "ぷてち"
    ],
    "yt_search": "ラトナ・プティ -Ratna Petit-"
  },
  {
    "id": "sukoya",
    "agency": "NIJISANJI",
    "cn": "健屋花那",
    "sub": "NIJISANJI · 健屋花那",
    "query": "健屋花那 切り抜き",
    "bili_kw": "健屋花那",
    "aliases": [
      "健屋花那",
      "健屋"
    ],
    "yt_search": "健屋花那【にじさんじ】KanaSukoya"
  },
  {
    "id": "shellin",
    "agency": "NIJISANJI",
    "cn": "谢林·伯艮第",
    "sub": "NIJISANJI · シェリン",
    "query": "シェリン・バーガンディ 切り抜き",
    "bili_kw": "谢林",
    "aliases": [
      "シェリン・バーガンディ",
      "シェリン"
    ],
    "yt_search": "シェリン・バーガンディ -Shellin Burgundy-"
  },
  {
    "id": "mao",
    "agency": "NIJISANJI",
    "cn": "魔使真央",
    "sub": "NIJISANJI · 魔使マオ",
    "query": "魔使マオ 切り抜き",
    "bili_kw": "魔使真央",
    "aliases": [
      "魔使マオ",
      "マオ"
    ],
    "yt_search": "魔使マオ -matsukai mao-"
  },
  {
    "id": "nagao",
    "agency": "NIJISANJI",
    "cn": "长尾景",
    "sub": "NIJISANJI · 長尾景",
    "query": "長尾景 切り抜き",
    "bili_kw": "长尾景",
    "aliases": [
      "長尾景",
      "長尾"
    ],
    "yt_search": "長尾 景 / Nagao Kei"
  },
  {
    "id": "sango",
    "agency": "NIJISANJI",
    "cn": "周央珊瑚",
    "sub": "NIJISANJI · 周央サンゴ",
    "query": "周央サンゴ 切り抜き",
    "bili_kw": "周央珊瑚",
    "aliases": [
      "周央サンゴ",
      "ンゴ"
    ],
    "yt_search": "周央 サンゴ / Suo Sango"
  },
  {
    "id": "leos",
    "agency": "NIJISANJI",
    "cn": "雷奥斯·文森特",
    "sub": "NIJISANJI · レオス",
    "query": "レオス・ヴィンセント 切り抜き",
    "bili_kw": "雷奥斯",
    "aliases": [
      "レオス・ヴィンセント",
      "レオス"
    ],
    "yt_search": "レオス・ヴィンセント / Leos.Vincent"
  },
  {
    "id": "oliver",
    "agency": "NIJISANJI",
    "cn": "奥利弗·埃文斯",
    "sub": "NIJISANJI · オリバー",
    "query": "オリバー・エバンス 切り抜き",
    "bili_kw": "奥利弗",
    "aliases": [
      "オリバー・エバンス",
      "教授"
    ],
    "yt_search": "オリバー・エバンス / Oliver Evans"
  },
  {
    "id": "lain",
    "agency": "NIJISANJI",
    "cn": "莱恩·帕特森",
    "sub": "NIJISANJI · レイン",
    "query": "レイン・パターソン 切り抜き",
    "bili_kw": "莱恩 彩虹社",
    "aliases": [
      "レイン・パターソン",
      "パタ姐"
    ],
    "yt_search": "レイン・パターソン / Lain Paterson"
  },
  {
    "id": "kanato",
    "agency": "NIJISANJI",
    "cn": "风乐奏斗",
    "sub": "NIJISANJI · 風楽奏斗",
    "query": "風楽奏斗 切り抜き",
    "bili_kw": "风乐奏斗",
    "aliases": [
      "風楽奏斗",
      "奏斗"
    ],
    "yt_search": "風楽奏斗 / Fura Kanato"
  },
  {
    "id": "akira",
    "agency": "NIJISANJI",
    "cn": "四季凪圣来",
    "sub": "NIJISANJI · 四季凪アキラ",
    "query": "四季凪アキラ 切り抜き",
    "bili_kw": "四季凪",
    "aliases": [
      "四季凪アキラ",
      "四季凪"
    ],
    "yt_search": "四季凪アキラ / Shikinagi Akira"
  },
  {
    "id": "meruto",
    "agency": "NIJISANJI",
    "cn": "仓持めると",
    "sub": "NIJISANJI · 倉持めると",
    "query": "倉持めると 切り抜き",
    "bili_kw": "仓持めると",
    "aliases": [
      "倉持めると",
      "めると"
    ],
    "yt_search": "倉持めると / Kuramochi Meruto"
  },
  {
    "id": "toru",
    "agency": "NIJISANJI",
    "cn": "小清水透",
    "sub": "NIJISANJI · 小清水透",
    "query": "小清水透 切り抜き",
    "bili_kw": "小清水透",
    "aliases": [
      "小清水透",
      "しーちゃん"
    ],
    "yt_search": "小清水 透 / Koshimizu Toru"
  },
  {
    "id": "shishido",
    "agency": "NIJISANJI",
    "cn": "狮子堂あかり",
    "sub": "NIJISANJI · 獅子堂あかり",
    "query": "獅子堂あかり 切り抜き",
    "bili_kw": "狮子堂あかり",
    "aliases": [
      "獅子堂あかり",
      "あかり"
    ],
    "yt_search": "獅子堂 あかり / Shishido Akari"
  },
  {
    "id": "ittetsu",
    "agency": "NIJISANJI",
    "cn": "佐伯一彻",
    "sub": "NIJISANJI · 佐伯イッテツ",
    "query": "佐伯イッテツ 切り抜き",
    "bili_kw": "佐伯一彻",
    "aliases": [
      "佐伯イッテツ",
      "イッテツ"
    ],
    "yt_search": "佐伯イッテツ / Saiki Ittetsu"
  },
  {
    "id": "shou",
    "agency": "NIJISANJI",
    "cn": "星导晶",
    "sub": "NIJISANJI · 星導ショウ",
    "query": "星導ショウ 切り抜き",
    "bili_kw": "星导晶",
    "aliases": [
      "星導ショウ",
      "星導"
    ],
    "yt_search": "星導ショウ / Hoshirube Sho"
  },
  {
    "id": "kagetsu",
    "agency": "NIJISANJI",
    "cn": "丛云花月",
    "sub": "NIJISANJI · 叢雲カゲツ",
    "query": "叢雲カゲツ 切り抜き",
    "bili_kw": "丛云花月",
    "aliases": [
      "叢雲カゲツ",
      "カゲツ"
    ],
    "yt_search": "叢雲カゲツ / Murakumo Kagetsu"
  },
  {
    "id": "rai",
    "agency": "NIJISANJI",
    "cn": "伊波雷",
    "sub": "NIJISANJI · 伊波ライ",
    "query": "伊波ライ 切り抜き",
    "bili_kw": "伊波雷",
    "aliases": [
      "伊波ライ",
      "伊波"
    ],
    "yt_search": "伊波ライ / Inami Rai"
  },
  {
    "id": "kaisei",
    "agency": "NIJISANJI",
    "cn": "魁星",
    "sub": "NIJISANJI · 魁星",
    "query": "魁星 にじさんじ 切り抜き",
    "bili_kw": "魁星 彩虹社",
    "aliases": [
      "魁星"
    ],
    "yt_search": "魁星 / Kaisei【にじさんじ】"
  },
  {
    "id": "ness",
    "agency": "NIJISANJI",
    "cn": "榊ネス",
    "sub": "NIJISANJI · 榊ネス",
    "query": "榊ネス 切り抜き",
    "bili_kw": "榊ネス",
    "aliases": [
      "榊ネス",
      "ネス"
    ],
    "yt_search": "榊ネス / Sakaki Ness"
  },
  {
    "id": "enna",
    "agency": "NIJISANJI EN",
    "cn": "Enna Alouette",
    "sub": "NIJISANJI EN",
    "query": "Enna Alouette clip",
    "bili_kw": "Enna",
    "aliases": [
      "Enna Alouette",
      "Enna"
    ],
    "yt_search": "Enna Alouette 【NIJISANJI EN】",
    "require_jp_kana": false,
    "hardsub_required": false
  }
];

  const BASE_PALETTE = {
  "YELLOW": [
    "#FFE45C",
    "#141414",
    72,
    7
  ],
  "WHITE": [
    "#FFFFFF",
    "#141414",
    72,
    7
  ],
  "PINK": [
    "#EE6496",
    "#FFFFFF",
    74,
    7
  ],
  "CYAN": [
    "#38BEDC",
    "#FFFFFF",
    74,
    7
  ],
  "BLUE": [
    "#3278DC",
    "#FFFFFF",
    74,
    7
  ],
  "PURPLE": [
    "#8C5AD8",
    "#FFFFFF",
    74,
    7
  ],
  "GREEN": [
    "#18C028",
    "#FFFFFF",
    74,
    7
  ],
  "ORANGE": [
    "#F07810",
    "#FFFFFF",
    74,
    7
  ],
  "RED": [
    "#D81818",
    "#FFFFFF",
    76,
    7
  ],
  "DARK": [
    "#525A6E",
    "#FFFFFF",
    74,
    7
  ],
  "BLK_WHT": [
    "#1E1E1E",
    "#FFFFFF",
    76,
    7
  ],
  "RED_EMP": [
    "#D81818",
    "#FFFFFF",
    88,
    8
  ],
  "RED_YEL_EMP": [
    "#D81818",
    "#FFE020",
    86,
    8
  ],
  "YEL_RED_EMP": [
    "#FFC800",
    "#D81818",
    86,
    8
  ],
  "YBIG": [
    "#FFE45C",
    "#141414",
    86,
    8
  ],
  "WBIG": [
    "#FFFFFF",
    "#141414",
    86,
    8
  ]
};

  const FONT_PRESETS = [
  {
    "name": "Noto Sans SC Black",
    "label": "Noto Sans SC Black（B 站熟肉标准粗黑 · 推荐）",
    "kind": "heavy"
  },
  {
    "name": "Noto Sans SC",
    "label": "Noto Sans SC（思源黑体）",
    "kind": "heavy"
  },
  {
    "name": "Source Han Sans CN Bold",
    "label": "Source Han Sans CN Bold（思源黑体 CN 粗体）",
    "kind": "heavy"
  },
  {
    "name": "Microsoft YaHei Bold",
    "label": "Microsoft YaHei Bold（微软雅黑粗体 · 免装）",
    "kind": "heavy"
  },
  {
    "name": "Microsoft YaHei",
    "label": "Microsoft YaHei（微软雅黑）",
    "kind": "heavy"
  },
  {
    "name": "SimHei",
    "label": "SimHei（黑体 · 免装）",
    "kind": "heavy"
  },
  {
    "name": "YouYuan",
    "label": "YouYuan（幼圆 · 圆体）",
    "kind": "round"
  },
  {
    "name": "SimSun",
    "label": "SimSun（宋体 · 衬线）",
    "kind": "serif"
  },
  {
    "name": "KaiTi",
    "label": "KaiTi（楷体）",
    "kind": "round"
  },
  {
    "name": "DengXian",
    "label": "DengXian（等线）",
    "kind": "heavy"
  }
];

  const CURATED_BILI_FONTS = [
    "Noto Sans SC Black",
    "Noto Sans SC",
    "Source Han Sans CN Bold",
    "Microsoft YaHei Bold",
    "SimHei",
  ];

  const DEFAULT_GLOSSARY = [
  {
    "ja": "ローレン・イロアス",
    "zh": "劳伦·伊罗斯（简称：劳伦）"
  },
  {
    "ja": "ぷりん・らら・もーど",
    "zh": "布琳・拉拉・莫德（简称：布丁）"
  },
  {
    "ja": "戌亥とこ",
    "zh": "とこ前辈"
  },
  {
    "ja": "Speciale / すぺしゃーれ",
    "zh": "Speciale（不音译）"
  }
];

  const DEFAULT_RADAR = {
  "own_bili_author": "",
  "window_days": 7,
  "min_duration_sec": 15,
  "max_duration_sec": 660,
  "include_shorts": true,
  "daily_quota": 5,
  "min_channel_subs": 5000,
  "min_views_fallback": 15000,
  "excluded_short_max_sec": 180,
  "favorite_channels": [],
  "excluded_channels": [],
  "special_rules": [
    {
      "id": "gta_new_server",
      "name": "新 GTA 服高热度专区（VSPO / NIJISANJI）",
      "enabled": true,
      "queries": [
        "GTA ぶいすぽ 切り抜き",
        "GTA にじさんじ 切り抜き",
        "GTAサーバー 切り抜き"
      ],
      "min_views": 20000,
      "max_picks": 3,
      "note": "不限具体 liver，只抓高热度爆款切片"
    }
  ],
  "targets": [
    {
      "id": "kurumu",
      "agency": "VSPO!",
      "cn": "夜乃くろむ",
      "sub": "VSPO! · 夜乃krm",
      "query": "夜乃くろむ 切り抜き",
      "bili_kw": "夜乃くろむ",
      "aliases": [
        "夜乃くろむ",
        "くろむ"
      ],
      "yt_search": "夜乃くろむ / Yano Kuromu",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "ririmu",
      "agency": "NIJISANJI",
      "cn": "魔界莉莉姆",
      "sub": "NIJISANJI · 魔界ノりりむ",
      "query": "魔界ノりりむ 切り抜き",
      "bili_kw": "魔界莉莉姆",
      "aliases": [
        "魔界ノりりむ",
        "りりむ"
      ],
      "yt_search": "魔界ノりりむ にじさんじ",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "tamako",
      "agency": "NIJISANJI",
      "cn": "云母玉子",
      "sub": "NIJISANJI · Speciale",
      "query": "雲母たまこ 切り抜き",
      "bili_kw": "云母玉子",
      "aliases": [
        "雲母たまこ",
        "たまこ"
      ],
      "yt_search": "雲母たまこ / Kirara Tamako",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "soma",
      "agency": "NIJISANJI",
      "cn": "酒寄飒马",
      "sub": "NIJISANJI · Speciale",
      "query": "酒寄颯馬 切り抜き",
      "bili_kw": "酒寄飒马",
      "aliases": [
        "酒寄颯馬",
        "酒寄",
        "颯馬"
      ],
      "yt_search": "酒寄颯馬 / Sakayori Soma",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "berry",
      "agency": "NIJISANJI",
      "cn": "早乙女蓓丽",
      "sub": "NIJISANJI · Speciale",
      "query": "早乙女ベリー 切り抜き",
      "bili_kw": "早乙女蓓丽",
      "aliases": [
        "早乙女ベリー",
        "ベリー"
      ],
      "yt_search": "早乙女ベリー / Saotome Berry",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "sumire",
      "agency": "VSPO!",
      "cn": "花芽すみれ",
      "sub": "VSPO! · 花芽堇",
      "query": "花芽すみれ 切り抜き",
      "bili_kw": "花芽堇",
      "aliases": [
        "花芽すみれ",
        "すみれ"
      ],
      "yt_search": "花芽すみれ / Kaga Sumire",
      "require_jp_kana": true,
      "hardsub_required": true
    },
    {
      "id": "enna",
      "agency": "NIJISANJI EN",
      "cn": "Enna Alouette",
      "sub": "NIJISANJI EN",
      "query": "Enna Alouette clip",
      "bili_kw": "Enna",
      "aliases": [
        "Enna Alouette",
        "Enna"
      ],
      "yt_search": "Enna Alouette 【NIJISANJI EN】",
      "require_jp_kana": false,
      "hardsub_required": false
    }
  ]
};

  const DEFAULT_SUBTITLES = {
  "font_name": "Noto Sans SC Black",
  "font_scale": 1.0,
  "margin_l": 80,
  "margin_r": 80,
  "mv1": 165,
  "mv2": 315,
  "mv_big": 230,
  "auto_follow_pos": false,
  "auto_match_font": true,
  "font_heavy": "Noto Sans SC Black",
  "font_round": "YouYuan",
  "font_serif": "SimSun"
};

  const DEFAULT_LLM = {
  "default": {
    "base_url": "https://api.deepseek.com/v1",
    "api_key": "",
    "model": "deepseek-chat",
    "proxy_mode": "proxy"
  },
  "radar_dedup": {
    "base_url": "",
    "api_key": "",
    "model": ""
  },
  "vision_ocr": {
    "base_url": "",
    "api_key": "",
    "model": "deepseek-v4.1-flash"
  },
  "audio_asr": {
    "base_url": "",
    "api_key": "",
    "model": "whisper-1"
  },
  "translate": {
    "base_url": "",
    "api_key": "",
    "model": ""
  },
  "long_audit": {
    "base_url": "",
    "api_key": "",
    "model": ""
  },
  "custom_ai": {
    "base_url": "",
    "api_key": "",
    "model": ""
  }
};

  const DEFAULT_CONFIG = {
  "llm": {
    "default": {
      "base_url": "https://api.deepseek.com/v1",
      "api_key": "",
      "model": "deepseek-chat",
      "proxy_mode": "proxy"
    },
    "radar_dedup": {
      "base_url": "",
      "api_key": "",
      "model": ""
    },
    "vision_ocr": {
      "base_url": "",
      "api_key": "",
      "model": "deepseek-v4.1-flash"
    },
    "audio_asr": {
      "base_url": "",
      "api_key": "",
      "model": "whisper-1"
    },
    "translate": {
      "base_url": "",
      "api_key": "",
      "model": ""
    },
    "long_audit": {
      "base_url": "",
      "api_key": "",
      "model": ""
    },
    "custom_ai": {
      "base_url": "",
      "api_key": "",
      "model": ""
    }
  },
  "scan": {
    "scan_fps": 2,
    "roi_preset": "wide_bottom",
    "roi": [
      80,
      1840,
      750,
      1055
    ],
    "rois": [
      [
        80,
        1840,
        750,
        1055
      ]
    ],
    "custom_roi_presets": [],
    "min_sub_duration": 0.25,
    "dedup_adjacent_text": true
  },
  "subtitles": {
    "font_name": "Noto Sans SC Black",
    "font_scale": 1.0,
    "margin_l": 80,
    "margin_r": 80,
    "mv1": 165,
    "mv2": 315,
    "mv_big": 230,
    "auto_follow_pos": false,
    "auto_match_font": true,
    "font_heavy": "Noto Sans SC Black",
    "font_round": "YouYuan",
    "font_serif": "SimSun"
  },
  "delivery": {
    "bio_template": "{url}\n50音都认不全的人也能做的人工不采用纯AI渣熟自用 欢迎纠错\n原日文标题：{orig_title}",
    "default_tags": [
      "虚拟偶像",
      "NIJISANJI",
      "VSPO",
      "VTuber",
      "切片"
    ]
  },
  "glossary": [
    {
      "ja": "ローレン・イロアス",
      "zh": "劳伦·伊罗斯（简称：劳伦）"
    },
    {
      "ja": "ぷりん・らら・もーど",
      "zh": "布琳・拉拉・莫德（简称：布丁）"
    },
    {
      "ja": "戌亥とこ",
      "zh": "とこ前辈"
    },
    {
      "ja": "Speciale / すぺしゃーれ",
      "zh": "Speciale（不音译）"
    }
  ],
  "radar": {
    "own_bili_author": "",
    "window_days": 7,
    "min_duration_sec": 15,
    "max_duration_sec": 660,
    "include_shorts": true,
    "daily_quota": 5,
    "min_channel_subs": 5000,
    "min_views_fallback": 15000,
    "excluded_short_max_sec": 180,
    "favorite_channels": [],
    "excluded_channels": [],
    "special_rules": [
      {
        "id": "gta_new_server",
        "name": "新 GTA 服高热度专区（VSPO / NIJISANJI）",
        "enabled": true,
        "queries": [
          "GTA ぶいすぽ 切り抜き",
          "GTA にじさんじ 切り抜き",
          "GTAサーバー 切り抜き"
        ],
        "min_views": 20000,
        "max_picks": 3,
        "note": "不限具体 liver，只抓高热度爆款切片"
      }
    ],
    "targets": [
      {
        "id": "kurumu",
        "agency": "VSPO!",
        "cn": "夜乃くろむ",
        "sub": "VSPO! · 夜乃krm",
        "query": "夜乃くろむ 切り抜き",
        "bili_kw": "夜乃くろむ",
        "aliases": [
          "夜乃くろむ",
          "くろむ"
        ],
        "yt_search": "夜乃くろむ / Yano Kuromu",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "ririmu",
        "agency": "NIJISANJI",
        "cn": "魔界莉莉姆",
        "sub": "NIJISANJI · 魔界ノりりむ",
        "query": "魔界ノりりむ 切り抜き",
        "bili_kw": "魔界莉莉姆",
        "aliases": [
          "魔界ノりりむ",
          "りりむ"
        ],
        "yt_search": "魔界ノりりむ にじさんじ",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "tamako",
        "agency": "NIJISANJI",
        "cn": "云母玉子",
        "sub": "NIJISANJI · Speciale",
        "query": "雲母たまこ 切り抜き",
        "bili_kw": "云母玉子",
        "aliases": [
          "雲母たまこ",
          "たまこ"
        ],
        "yt_search": "雲母たまこ / Kirara Tamako",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "soma",
        "agency": "NIJISANJI",
        "cn": "酒寄飒马",
        "sub": "NIJISANJI · Speciale",
        "query": "酒寄颯馬 切り抜き",
        "bili_kw": "酒寄飒马",
        "aliases": [
          "酒寄颯馬",
          "酒寄",
          "颯馬"
        ],
        "yt_search": "酒寄颯馬 / Sakayori Soma",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "berry",
        "agency": "NIJISANJI",
        "cn": "早乙女蓓丽",
        "sub": "NIJISANJI · Speciale",
        "query": "早乙女ベリー 切り抜き",
        "bili_kw": "早乙女蓓丽",
        "aliases": [
          "早乙女ベリー",
          "ベリー"
        ],
        "yt_search": "早乙女ベリー / Saotome Berry",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "sumire",
        "agency": "VSPO!",
        "cn": "花芽すみれ",
        "sub": "VSPO! · 花芽堇",
        "query": "花芽すみれ 切り抜き",
        "bili_kw": "花芽堇",
        "aliases": [
          "花芽すみれ",
          "すみれ"
        ],
        "yt_search": "花芽すみれ / Kaga Sumire",
        "require_jp_kana": true,
        "hardsub_required": true
      },
      {
        "id": "enna",
        "agency": "NIJISANJI EN",
        "cn": "Enna Alouette",
        "sub": "NIJISANJI EN",
        "query": "Enna Alouette clip",
        "bili_kw": "Enna",
        "aliases": [
          "Enna Alouette",
          "Enna"
        ],
        "yt_search": "Enna Alouette 【NIJISANJI EN】",
        "require_jp_kana": false,
        "hardsub_required": false
      }
    ]
  },
  "custom_tools": [
    {
      "id": "bili_pin_comment",
      "name": "生成 B 站评论区置顶梗科普（例）",
      "slot": "translate",
      "enabled": false,
      "pin_sidebar": false,
      "system_prompt": "你是资深管人熟肉 UP 主。请根据下面输入的切片背景或台词，写一段幽默精炼的 B 站置顶评论（含相关前情提要、登场人物介绍和玩梗科普，200字以内）。"
    },
    {
      "id": "daily_hot_digest",
      "name": "一键总结今日切片圈热点（例）",
      "slot": "radar_dedup",
      "enabled": false,
      "pin_sidebar": false,
      "system_prompt": "你是管人圈日报编辑。请根据输入的今日切片标题列表，用 3～5 条要点总结今天 VSPO 与彩虹社最火的联动或爆笑事件。"
    }
  ]
};

  // 发布前请由 Muse 将下方仓库地址替换为实际 GitHub 仓库 URL（所有网页端「本地版推荐」按钮自动跟随此地址）
  const GITHUB_REPO_URL = "https://github.com/d3seo-studio/vtuber-clip-studio";
  const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL.replace(/\/+$/, "")}/releases`;

  const Catalog = {
    MAX_DURATION_SEC,
    GITHUB_REPO_URL,
    GITHUB_RELEASES_URL,
    BUILTIN_CATALOG,
    BASE_PALETTE,
    FONT_PRESETS,
    CURATED_BILI_FONTS,
    DEFAULT_GLOSSARY,
    DEFAULT_RADAR,
    DEFAULT_SUBTITLES,
    DEFAULT_LLM,
    DEFAULT_CONFIG,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Catalog;
  global.VCSCatalog = Catalog;
})(typeof window !== "undefined" ? window : globalThis);
