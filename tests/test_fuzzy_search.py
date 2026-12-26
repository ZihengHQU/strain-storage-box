"""Synthetic inventory only. No database, server or network needed."""
import copy
import unittest
from datetime import date

from fuzzy_search import rank_records


YEAR = date.today().year
ROWS = [
    dict(strainName="AB-017", species="Saccharomyces cerevisiae", boxName="蓝色盒",
         slot=17, notes="小林交接", storageDate=f"{YEAR-1}-03-08",
         address="U2-B03-2 2 号冰箱 上层 下架 第3排 B列 外起第2盒"),
    dict(strainName="AB-018", species="测试种类", boxName="白色盒",
         slot=18, notes="小林交接", storageDate=f"{YEAR}-03-21",
         address="U2-B03-2 1 号冰箱 上层 下架 第3排 B列 外起第2盒"),
    dict(strainName="北区样本", species="酿酒酵母", boxName="留样",
         slot=3, notes="标签蓝色", storageDate="", address="未定位"),
]


class FuzzySearchTest(unittest.TestCase):
    def names(self, query, **kwargs):
        return [r["strainName"] for r in rank_records(query, ROWS, **kwargs)]

    def test_phonetic_aliases_and_typos(self):
        for query in ("帮我找找酿酒酵母的君珠", "s. cerevisiae", "出芽酵母", "酿酒校母"):
            with self.subTest(query=query):
                self.assertCountEqual(self.names(query), ["AB-017", "北区样本"])
        self.assertEqual(self.names("北区样木"), ["北区样本"])

    def test_identifier_ranking(self):
        for query in ("ＡＢ－０１８", "编号为ab_018", "AB018", "ab081", "A B 零 一 八", "AB 零一八"):
            self.assertEqual(self.names(query)[0], "AB-018")
        self.assertEqual(self.names("第十七格"), ["AB-017"])
        self.assertEqual(self.names("17号格"), ["AB-017"])
        self.assertEqual(self.names("18")[0], "AB-018")

    def test_dates(self):
        self.assertEqual(self.names("去年三月份保藏的酿酒酵母"), ["AB-017"])
        self.assertEqual(self.names("今年3月"), ["AB-018"])
        self.assertEqual(self.names("3月8日"), ["AB-017"])
        self.assertEqual(self.names(f"{YEAR-1}-03"), ["AB-017"])
        self.assertEqual(self.names(f"{YEAR}/03/21"), ["AB-018"])
        self.assertEqual(self.names("3月份"), ["AB-017", "AB-018"])
        self.assertEqual(self.names("今年3月酿酒酵母"), [])

    def test_location_and_notes(self):
        self.assertEqual(self.names("二号冰箱"), ["AB-017"])
        self.assertEqual(self.names("U2-B03-2"), ["AB-017", "AB-018"])
        self.assertEqual(self.names("一号冰箱上层B列"), ["AB-018"])
        self.assertEqual(self.names("二号冰箱上层第二排B列"), [])
        self.assertEqual(self.names("未定位"), ["北区样本"])
        self.assertEqual(self.names("蓝色保种盒")[0], "AB-017")
        self.assertEqual(self.names("备注里有小林的菌株"), ["AB-017", "AB-018"])

    def test_exact_position_boundaries_and_spoken_query(self):
        different = dict(ROWS[1], address="U2-B03-10 11 号冰箱 上层 下架 第3排 B列 外起第10盒")
        near = dict(ROWS[0], address="U2-B03-1 1 号冰箱 上层 下架 第3排 B列 外起第1盒 最外侧 靠门")
        for q in ("1 号冰箱", "盒位码 U2-B03-1", "去年 3 月存的，编号里好像有 017，在上层靠门的盒子里",
                  "我记得它在最外面", "第一个盒子"):
            with self.subTest(q=q):
                hits = rank_records(q, [different, near])
                self.assertEqual([r["strainName"] for r in hits], ["AB-017"])

    def test_model_hints(self):
        hints = dict(terms=["小林"], aliases=["留样"], dateFrom=f"{YEAR}-01-01",
                     dateTo=f"{YEAR}-06-01", slot=18)
        self.assertEqual(self.names("他交的", hints=hints), ["AB-018"])
        self.assertEqual(self.names("别的说法", hints={"aliases": ["留样"]}), ["北区样本"])
        self.assertEqual(self.names("小林", hints={"terms": [None], "slot": True, "dateTo": {}}),
                         ["AB-017", "AB-018"])

    def test_relevance_limit_and_purity(self):
        for query in ("", "君珠", "帮我找一下菌株", "不存在的紫色标签", "ZZ-99888", "二十十格"):
            self.assertEqual(self.names(query), [])
        original = copy.deepcopy(ROWS)
        hits = rank_records("帮我找一下上层小林的菌株", ROWS, limit=1)
        self.assertEqual(len(hits), 1)
        self.assertTrue(1 <= len(hits[0]["reasons"]) <= 3)
        self.assertIn("备注", "".join(hits[0]["reasons"]))
        self.assertEqual(ROWS, original)
        self.assertEqual(rank_records("小林", ROWS, limit=0), [])
