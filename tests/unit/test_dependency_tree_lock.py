"""Tests for building dependency tree from lockfile snapshot and edges."""
from release_management.dependency_tree_service import build_tree_from_lock
from release_management.dependency_resolver import flatten_tree


def _items(*pairs):
    return [
        {"component_name": name, "public_version": version}
        for name, version in pairs
    ]


class TestLockTree:
    def test_builds_parent_child_tree_from_edges(self):
        roots = build_tree_from_lock(
            _items(("torch", "2.5.1"), ("numpy", "1.26.4"), ("foo", "1.0")),
            [
                {
                    "parent_name": "torch",
                    "parent_version": "2.5.1",
                    "child_name": "numpy",
                    "child_specifier": ">=1.26,<2",
                },
                {
                    "parent_name": "torch",
                    "parent_version": "2.5.1",
                    "child_name": "foo",
                    "child_specifier": ">=1.0",
                },
            ],
            [{
                "component_name": "torch",
                "version_constraint": "==2.5.1",
                "is_pinned": True,
                "public_version": "2.5.1",
            }],
        )
        assert [node.name for node in roots] == ["torch"]
        assert roots[0].constraint == "==2.5.1"
        flat = flatten_tree(roots)
        assert {(node.name, node.version) for node in flat} == {
            ("torch", "2.5.1"),
            ("numpy", "1.26.4"),
            ("foo", "1.0"),
        }
        numpy_node = next(node for node in flat if node.name == "numpy")
        assert numpy_node.parent_name == "torch"
        assert numpy_node.constraint == ">=1.26,<2"

    def test_multiple_versions_choose_versions_matching_each_parent(self):
        roots = build_tree_from_lock(
            _items(
                ("torch", "2.5.1"),
                ("foo", "1.0"),
                ("numpy", "1.26.4"),
                ("numpy", "2.3.5"),
            ),
            [
                {
                    "parent_name": "torch",
                    "child_name": "numpy",
                    "child_specifier": "==1.26.4",
                },
                {
                    "parent_name": "foo",
                    "child_name": "numpy",
                    "child_specifier": ">=2.0",
                },
            ],
            [],
        )
        flat = flatten_tree(roots)
        numpy_versions = sorted(
            node.version for node in flat if node.name == "numpy"
        )
        assert numpy_versions == ["1.26.4", "2.3.5"]
        assert all(node.path for node in flat)

    def test_no_edges_makes_every_package_a_root(self):
        roots = build_tree_from_lock(
            _items(("numpy", "1.26.4"), ("torch", "2.5.1")),
            [],
            [],
        )
        assert sorted(node.name for node in roots) == ["numpy", "torch"]

    def test_max_nodes_limit(self):
        roots = build_tree_from_lock(
            _items(*[(f"pkg-{index}", "1.0") for index in range(10)]),
            [],
            [],
            max_nodes=3,
        )
        assert len(roots) == 3
