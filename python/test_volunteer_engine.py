import unittest
from python.analytics import staff_analytics
from python.csv_export import export_org_attendance_csv, export_reports_csv
from python.matching import match_opportunities
from python.utils import sanitize_csv_cell


class VolunteerEngineTests(unittest.TestCase):
    def test_match_opportunities_scoring(self) -> None:
        payload = {
            "volunteer": {
                "skills": "First Aid, Logistics, Coastal Cleanup",
                "location_city": "Imus, Cavite",
                "verification_status": "verified",
            },
            "events": [
                {
                    "id": 10,
                    "skills_needed": "First Aid, Logistics",
                    "location": "Imus Baywalk, Cavite",
                    "org_verified": "verified",
                },
                {
                    "id": 11,
                    "skills_needed": "Graphic Design, Video",
                    "location": "Davao City",
                    "org_verified": "unverified",
                },
            ],
        }
        res = match_opportunities(payload)
        self.assertEqual(res["scores"]["10"]["match_score"], 100)
        self.assertEqual(res["scores"]["10"]["matched_skills"], ["First Aid", "Logistics"])
        self.assertTrue(res["scores"]["10"]["location_match"])
        self.assertEqual(res["scores"]["11"]["match_score"], 10)
        self.assertFalse(res["scores"]["11"]["location_match"])

    def test_staff_analytics_metrics(self) -> None:
        payload = {
            "reports": [
                {
                    "id": 1,
                    "status": "open",
                    "category": "Safety Concern",
                    "target_active_reports": 3,
                    "created_at": "2026-11-20T10:00:00Z",
                    "resolved_at": None,
                },
                {
                    "id": 2,
                    "status": "resolved",
                    "category": "Misleading Info",
                    "target_active_reports": 0,
                    "created_at": "2026-11-20T08:00:00Z",
                    "resolved_at": "2026-11-20T12:00:00Z",
                },
            ]
        }
        res = staff_analytics(payload)
        self.assertEqual(res["total_reports"], 2)
        self.assertEqual(res["open_count"], 1)
        self.assertEqual(res["open_rate_pct"], 50.0)
        self.assertEqual(res["avg_resolution_hours"], 4.0)
        self.assertGreater(res["priority_scores"]["1"], res["priority_scores"]["2"])

    def test_csv_formula_injection_defense(self) -> None:
        self.assertEqual(sanitize_csv_cell("=CMD('calc')"), "'=CMD('calc')")
        self.assertEqual(sanitize_csv_cell("+SUM(A1:A2)"), "'+SUM(A1:A2)")
        self.assertEqual(sanitize_csv_cell("-10"), "'-10")
        self.assertEqual(sanitize_csv_cell("@evil"), "'@evil")
        self.assertEqual(sanitize_csv_cell("Safe Title"), "Safe Title")

        csv_out = export_reports_csv(
            {
                "reports": [
                    {
                        "id": 5,
                        "status": "open",
                        "category": "Safety Concern",
                        "target_type": "event",
                        "target_label": "=HYPERLINK(\"http://evil\")",
                        "target_active_reports": 1,
                        "reporter_name": "Alice",
                        "reporter_role": "volunteer",
                        "description": "Test\nline",
                        "created_at": "2026-11-20T10:00:00Z",
                    }
                ]
            }
        )
        self.assertIn("'=HYPERLINK", csv_out)
        self.assertIn("Test line", csv_out)

    def test_org_attendance_csv_export(self) -> None:
        csv_out = export_org_attendance_csv(
            {
                "applicants": [
                    {
                        "application_id": 7,
                        "first_name": "Juan",
                        "last_name": "Dela Cruz",
                        "email": "juan@example.com",
                        "phone": "09171234567",
                        "event_title": "Tree Planting",
                        "interest_role": "Logistics",
                        "verification_status": "verified",
                        "application_status": "completed",
                        "checked_in_at": "2026-11-22T08:00:00Z",
                        "checked_out_at": "2026-11-22T12:00:00Z",
                        "logged_hours": 4,
                        "attendance_method": "qr_scan",
                    }
                ]
            }
        )
        self.assertIn("Juan Dela Cruz", csv_out)
        self.assertIn("Tree Planting", csv_out)
        self.assertIn("qr_scan", csv_out)


if __name__ == "__main__":
    unittest.main()
