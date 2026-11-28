pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import EchoMusic.Shell
import EchoMusic.Theme
import EchoMusic.Controls
import EchoMusic.PluginSdk 1.0

// 网络FM插件页：目录与收藏只读绑定 plugin.ui.state（entry.mjs 发布），
// 播放/收藏动作经 plugin.executeCommand 交回插件入口执行；播放状态直接
// 读宿主播放器快照（sourceId 被宿主限定为 tingfm-radio/station/<postId>）。
Item {
    id: root

    required property EchoPluginContext plugin
    required property RouteContext context
    readonly property bool pageActive: context.active && plugin.active
    objectName: "tingfmNetworkFmPage"

    // ---------- 插件发布的只读状态 ----------
    readonly property var fmCatalog: plugin.ui.state.fmCatalog || null
    readonly property var groups: fmCatalog && fmCatalog.groups ? fmCatalog.groups : []
    readonly property var saved: plugin.ui.state.fmSaved || []
    readonly property string catalogUpdate: fmCatalog && fmCatalog.update ? String(fmCatalog.update) : ""
    readonly property string catalogError: fmCatalog && fmCatalog.error ? String(fmCatalog.error) : ""

    // ---------- 播放状态（宿主播放器快照） ----------
    readonly property string sourcePrefix: "tingfm-radio/station/"
    readonly property string playingId: {
        const track = plugin.player.snapshot.track;
        const sourceId = track && track.sourceId ? String(track.sourceId) : "";
        return sourceId.indexOf(sourcePrefix) === 0 ? sourceId.substring(sourcePrefix.length) : "";
    }
    readonly property bool playing: !!plugin.player.snapshot.playing

    // ---------- 本地浏览状态 ----------
    property int activeGroupIndex: 0
    property int activeRegionIndex: 0
    property string regionFilter: ""
    property string searchKeyword: ""
    property bool searchSubmitted: false
    property var searchResults: []

    // 当前选中的大区/地域（目录刷新后索引越界时收敛到末项）
    readonly property var currentGroup: groups.length > 0 ? groups[Math.min(activeGroupIndex, groups.length - 1)] : null
    readonly property var currentRegion: currentGroup && currentGroup.regions && currentGroup.regions.length > 0 ? currentGroup.regions[Math.min(activeRegionIndex, currentGroup.regions.length - 1)] : null
    // 地域内电台列表 + 防抖后的筛选
    readonly property var regionStations: {
        const list = currentRegion && currentRegion.stations ? currentRegion.stations : [];
        const kw = regionFilter.trim();
        if (!kw)
            return list;
        const out = [];
        for (let i = 0; i < list.length; i++)
            if (String(list[i].title).indexOf(kw) >= 0)
                out.push(list[i]);
        return out;
    }

    // 发动作命令：结果由 entry.mjs 经 toast 与 ui.state 反馈
    function fire(name, args) {
        plugin.executeCommand(name, args || {});
    }
    // 点卡切换：正在播放则停止，否则播放（沿旧版行为）
    function playToggle(stationId) {
        if (playingId === stationId && playing)
            fire("station.stop");
        else
            fire("station.play", {
                "id": stationId
            });
    }
    // 搜索结果点击：先收藏再播放（沿旧版 addAndPlay 行为）
    function addAndPlay(stationId) {
        fire("station.save", {
            "id": stationId
        });
        playToggle(stationId);
    }
    function isSaved(stationId) {
        for (let i = 0; i < saved.length; i++)
            if (saved[i].id === stationId)
                return true;
        return false;
    }
    // 全目录搜索：按台名子串匹配，重复 id 只保留首个
    function searchStations() {
        const kw = searchKeyword.trim();
        searchSubmitted = true;
        if (!kw) {
            searchResults = [];
            return;
        }
        const results = [];
        const seen = {};
        for (let gi = 0; gi < groups.length; gi++) {
            const regions = groups[gi].regions || [];
            for (let ri = 0; ri < regions.length; ri++) {
                const stations = regions[ri].stations || [];
                for (let si = 0; si < stations.length; si++) {
                    const station = stations[si];
                    if (String(station.title).indexOf(kw) >= 0 && !seen[station.id]) {
                        seen[station.id] = true;
                        results.push(station);
                    }
                }
            }
        }
        searchResults = results;
    }

    // ---------- 面板容器 ----------
    component Panel: Rectangle {
        radius: Theme.cardRadius
        color: Theme.card
        border.color: Theme.subtleBorder
        border.width: 1
    }

    // 图标动作按钮：命中态用实心底色，其余悬停提亮
    component IconButton: Rectangle {
        id: iconButton

        property string glyph: ""
        property color tint: Theme.secondaryText
        property bool filled: false
        signal clicked

        implicitWidth: 30
        implicitHeight: 30
        radius: 10
        color: filled ? Theme.accent : (mouse.containsMouse ? Theme.withAlpha(Theme.accent, 0.18) : Theme.withAlpha(Theme.accent, 0.12))
        EchoIcon {
            anchors.centerIn: parent
            name: iconButton.glyph
            color: iconButton.filled ? Theme.accentForeground : iconButton.tint
            width: 16
            height: 16
        }
        MouseArea {
            id: mouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: iconButton.clicked()
        }
    }

    // 文本按钮（搜索 / 刷新 / 重试）
    component TextButton: Rectangle {
        id: textButton

        property string text: ""
        signal clicked

        implicitWidth: textLabel.implicitWidth + 28
        implicitHeight: 34
        radius: Theme.itemRadius
        color: mouse.containsMouse ? Theme.withAlpha(Theme.accent, 0.88) : Theme.accent
        Label {
            id: textLabel
            anchors.centerIn: parent
            text: textButton.text
            font: Theme.font(13, Theme.semiboldWeight)
            color: Theme.accentForeground
        }
        MouseArea {
            id: mouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: textButton.clicked()
        }
    }

    // 输入框统一外观
    component Field: TextField {
        id: field

        selectByMouse: true
        font: Theme.font(13, Theme.regularWeight)
        color: Theme.text
        placeholderTextColor: Theme.withAlpha(Theme.secondaryText, 0.8)
        background: Rectangle {
            radius: Theme.itemRadius
            color: Theme.elevated
            border.color: field.activeFocus ? Theme.accent : Theme.subtleBorder
            border.width: 1
        }
    }

    // 空态/加载态提示行
    component Hint: Label {
        horizontalAlignment: Text.AlignHCenter
        font: Theme.font(13, Theme.regularWeight)
        color: Theme.secondaryText
    }

    // 大区/地域胶囊按钮
    component PillButton: Rectangle {
        id: pill

        property string text: ""
        property bool active: false
        signal clicked

        implicitWidth: pillLabel.implicitWidth + 24
        implicitHeight: 32
        radius: 10
        color: active ? Theme.withAlpha(Theme.accent, 0.14) : Theme.hover
        border.color: active ? Theme.accent : "transparent"
        border.width: 1
        Label {
            id: pillLabel
            anchors.centerIn: parent
            text: pill.text
            font: Theme.font(12, Theme.boldWeight)
            color: pill.active ? Theme.accent : Theme.secondaryText
        }
        MouseArea {
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: pill.clicked()
        }
    }

    // ---------- 电台卡片 ----------
    // 卡片整体点击 = 播放/停止；右侧按钮为 MouseArea 子层，点击不会冒泡到卡片
    component StationCard: Rectangle {
        id: card

        property var station: null
        property string subtitle: "听FM网络电台"
        property bool showHeart: true
        property bool showRemove: false
        // active：命中当前播放电台（无论播放/暂停）
        property bool active: false
        signal actionClicked
        signal heartClicked
        signal removeClicked

        implicitHeight: 72
        radius: Theme.cardRadius
        color: mouse.containsMouse && !mouse.pressed ? Theme.rowHover : Theme.elevated
        border.color: active ? Theme.accent : Theme.subtleBorder
        border.width: 1
        // 卡片级点击层必须先于内容声明：后声明的按钮 MouseArea 才能盖在
        // 它之上接收红心/播放点击，其余区域点击交给卡片播放切换
        MouseArea {
            id: mouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: card.actionClicked()
        }
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: 16
            anchors.rightMargin: 12
            spacing: 14
            EchoCover {
                Layout.preferredWidth: 44
                Layout.preferredHeight: 44
                source: card.station && card.station.cover ? String(card.station.cover) : ""
                cornerRadius: 12
                placeholderGlyph: "radio"
                coverAlt: card.station ? String(card.station.title || "") : ""
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.alignment: Qt.AlignVCenter
                spacing: 4
                Label {
                    Layout.fillWidth: true
                    text: card.station ? String(card.station.title || "") : ""
                    font: Theme.font(14, Theme.semiboldWeight)
                    color: Theme.text
                    elide: Text.ElideRight
                }
                Label {
                    Layout.fillWidth: true
                    text: card.subtitle
                    font: Theme.font(12, Theme.regularWeight)
                    color: Theme.secondaryText
                    elide: Text.ElideRight
                }
            }
            // 收藏状态
            IconButton {
                visible: card.showHeart
                glyph: root.isSaved(card.station ? String(card.station.id) : "") ? "heart-filled" : "heart"
                tint: root.isSaved(card.station ? String(card.station.id) : "") ? "#ef4444" : Theme.secondaryText
                onClicked: card.heartClicked()
            }
            // 播放/停止
            IconButton {
                glyph: card.active && root.playing ? "player-pause" : "player-play"
                tint: Theme.accent
                filled: card.active
                onClicked: card.actionClicked()
            }
            // 删除收藏（仅我的电台）
            IconButton {
                visible: card.showRemove
                glyph: "x"
                tint: Theme.secondaryText
                onClicked: card.removeClicked()
            }
        }
    }

    // ---------- 页面主体 ----------
    ScrollView {
        anchors.fill: parent
        contentWidth: availableWidth
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        clip: true

        ColumnLayout {
            width: root.width
            spacing: 16

            // 头部：标题 + 更新日期 + 手动刷新
            RowLayout {
                Layout.fillWidth: true
                Layout.leftMargin: 32
                Layout.rightMargin: 32
                Layout.topMargin: 24
                Label {
                    text: qsTr("网络FM")
                    font: Theme.font(18, Theme.semiboldWeight)
                    color: Theme.text
                }
                Item {
                    Layout.fillWidth: true
                }
                Label {
                    visible: root.catalogUpdate !== ""
                    text: root.catalogUpdate !== "" ? qsTr("更新 %1").arg(root.catalogUpdate) : ""
                    font: Theme.font(12, Theme.mediumWeight)
                    color: Theme.secondaryText
                }
                IconButton {
                    glyph: "refresh"
                    tint: Theme.secondaryText
                    onClicked: root.fire("catalog.refresh")
                }
            }

            // 目录整体不可用时给出原因与重试入口
            Panel {
                Layout.fillWidth: true
                Layout.leftMargin: 32
                Layout.rightMargin: 32
                implicitHeight: emptyColumn.implicitHeight + 24
                visible: root.groups.length === 0
                ColumnLayout {
                    id: emptyColumn
                    anchors.centerIn: parent
                    width: parent.width - 24
                    spacing: 12
                    Hint {
                        Layout.fillWidth: true
                        text: root.catalogError !== "" ? root.catalogError : qsTr("电台目录加载中…")
                        wrapMode: Text.Wrap
                    }
                    TextButton {
                        Layout.alignment: Qt.AlignHCenter
                        text: qsTr("重试")
                        onClicked: root.fire("catalog.refresh")
                    }
                }
            }

            // 搜索电台
            Panel {
                Layout.fillWidth: true
                Layout.leftMargin: 32
                Layout.rightMargin: 32
                implicitHeight: searchPanel.implicitHeight + 28
                ColumnLayout {
                    id: searchPanel
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 12
                    Label {
                        text: qsTr("搜索电台")
                        font: Theme.font(14, Theme.semiboldWeight)
                        color: Theme.secondaryText
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        Field {
                            id: searchField
                            Layout.fillWidth: true
                            placeholderText: qsTr("搜索电台名称...")
                            onTextChanged: root.searchKeyword = text
                            onAccepted: root.searchStations()
                        }
                        TextButton {
                            text: qsTr("搜索")
                            onClicked: root.searchStations()
                        }
                    }
                    Label {
                        visible: root.searchResults.length > 0
                        text: root.searchResults.length > 0 ? qsTr("搜索结果 (%1)").arg(root.searchResults.length) : ""
                        font: Theme.font(14, Theme.semiboldWeight)
                        color: Theme.secondaryText
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        visible: root.searchResults.length > 0
                        Repeater {
                            model: root.searchResults
                            delegate: StationCard {
                                required property var modelData
                                Layout.fillWidth: true
                                station: modelData
                                active: root.playingId === String(modelData.id)
                                onActionClicked: root.addAndPlay(String(modelData.id))
                                onHeartClicked: root.fire("station.toggleFavorite", {
                                    "id": String(modelData.id)
                                })
                            }
                        }
                    }
                    Hint {
                        visible: root.searchSubmitted && root.searchKeyword.trim() !== "" && root.searchResults.length === 0
                        text: qsTr("没有找到相关电台")
                    }
                }
            }

            // 我的电台（收藏）
            Panel {
                Layout.fillWidth: true
                Layout.leftMargin: 32
                Layout.rightMargin: 32
                implicitHeight: savedPanel.implicitHeight + 28
                ColumnLayout {
                    id: savedPanel
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 12
                    Label {
                        text: qsTr("我的电台 (%1)").arg(root.saved.length)
                        font: Theme.font(14, Theme.semiboldWeight)
                        color: Theme.secondaryText
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        visible: root.saved.length > 0
                        Repeater {
                            model: root.saved
                            delegate: StationCard {
                                required property var modelData
                                Layout.fillWidth: true
                                station: modelData
                                subtitle: qsTr("我的电台 · 听FM网络电台")
                                showHeart: false
                                showRemove: true
                                active: root.playingId === String(modelData.id)
                                onActionClicked: root.playToggle(String(modelData.id))
                                onRemoveClicked: root.fire("station.removeSaved", {
                                    "id": String(modelData.id)
                                })
                            }
                        }
                    }
                    Hint {
                        visible: root.saved.length === 0
                        text: qsTr("暂无收藏，去分区或搜索中添加")
                    }
                }
            }

            // 分区浏览
            Panel {
                Layout.fillWidth: true
                Layout.leftMargin: 32
                Layout.rightMargin: 32
                Layout.bottomMargin: 32
                implicitHeight: browsePanel.implicitHeight + 28
                ColumnLayout {
                    id: browsePanel
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 12

                    // 大区 tab 行
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 16
                        Label {
                            text: root.currentGroup && root.currentRegion ? `${root.currentGroup.name} · ${root.currentRegion.name}` : ""
                            font: Theme.font(12, Theme.boldWeight)
                            color: Theme.secondaryText
                            elide: Text.ElideMiddle
                            Layout.maximumWidth: 220
                        }
                        Item {
                            Layout.fillWidth: true
                        }
                        Row {
                            spacing: 4
                            Repeater {
                                model: root.groups
                                delegate: PillButton {
                                    required property var modelData
                                    required property int index
                                    text: String(modelData.name)
                                    active: root.activeGroupIndex === index
                                    onClicked: {
                                        root.activeGroupIndex = index;
                                        root.activeRegionIndex = 0;
                                        root.regionFilter = "";
                                        filterField.text = "";
                                    }
                                }
                            }
                        }
                    }

                    // 地域标签行（横向滚动）
                    Flickable {
                        Layout.fillWidth: true
                        implicitHeight: 34
                        contentWidth: regionRow.implicitWidth
                        contentHeight: height
                        clip: true
                        boundsBehavior: Flickable.StopAtBounds
                        ScrollBar.horizontal: ScrollBar {
                            policy: ScrollBar.AlwaysOff
                        }
                        Row {
                            id: regionRow
                            spacing: 8
                            Repeater {
                                model: root.currentGroup && root.currentGroup.regions ? root.currentGroup.regions : []
                                delegate: PillButton {
                                    required property var modelData
                                    required property int index
                                    text: String(modelData.name)
                                    active: root.activeRegionIndex === index
                                    onClicked: {
                                        root.activeRegionIndex = index;
                                        root.regionFilter = "";
                                        filterField.text = "";
                                    }
                                }
                            }
                        }
                    }

                    // 地域内筛选（180ms 防抖）
                    Field {
                        id: filterField
                        Layout.fillWidth: true
                        placeholderText: root.currentRegion ? qsTr("筛选 %1 电台...").arg(root.currentRegion.name) : qsTr("筛选电台...")
                        Timer {
                            id: filterDebounce
                            interval: 180
                            onTriggered: root.regionFilter = filterField.text
                        }
                        onTextChanged: filterDebounce.restart()
                    }

                    // 电台列表
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 8
                        visible: root.regionStations.length > 0
                        Repeater {
                            model: root.regionStations
                            delegate: StationCard {
                                required property var modelData
                                Layout.fillWidth: true
                                station: modelData
                                subtitle: root.currentRegion ? `${root.currentRegion.name} · 听FM网络电台` : "听FM网络电台"
                                active: root.playingId === String(modelData.id)
                                onActionClicked: root.playToggle(String(modelData.id))
                                onHeartClicked: root.fire("station.toggleFavorite", {
                                    "id": String(modelData.id)
                                })
                            }
                        }
                    }
                    Hint {
                        visible: root.groups.length > 0 && root.regionStations.length === 0
                        text: qsTr("暂无电台")
                    }
                }
            }
        }
    }
}
