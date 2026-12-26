import XCTest

/** Library motion clip: filter/sort/group sheet, hold menu, multi-select, and Add-to sheet */
extension MotionTests {
    func testLibrarySheetAndSelection() throws {
        try open("library-full")
        waitFor("Library")
        tab("Library")
        waitFor("10 titles")
        Thread.sleep(forTimeInterval: 0.8)

        let filterButton = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Filter, sort and group")).firstMatch
        filterButton.tap()
        waitFor("Not started")
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Sort"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Name"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Done"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.8)

        element("The Long Orbit").press(forDuration: 1.0)
        waitFor("Add to category")
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Add to category"].firstMatch.tap()
        waitFor("1 title selected")
        Thread.sleep(forTimeInterval: 0.7)
        element("Paper Tigers").tap()
        waitFor("2 titles selected")
        Thread.sleep(forTimeInterval: 0.8)
        let confirm = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "to a category")).firstMatch
        confirm.tap()
        waitFor("Add 2 titles to")
        Thread.sleep(forTimeInterval: 0.8)
        app.buttons["Done"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1.0)
    }
}
